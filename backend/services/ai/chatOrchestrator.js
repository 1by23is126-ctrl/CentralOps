const { v4: uuidv4 } = require('uuid');
const aiService = require('../aiService');
const auditService = require('../auditService');
const scopedContextService = require('./scopedContextService');
const conversationService = require('./conversationService');
const intelligenceService = require('./intelligenceService');
const predictiveAlertService = require('./predictiveAlertService');
const reportService = require('./reportService');
const aiToolService = require('./aiToolService');
const systemConfigService = require('../systemConfigService');
const { planOperatorActions, detectClauseTool } = require('./operatorPlanner');
const { aiProvider, sanitizeForPrompt, sanitizeUntrustedText } = require('./aiProvider');

function assessMultiActionCompleteness(userMessage, plannedSteps = [], data = {}) {
  const lower = String(userMessage || '').toLowerCase();
  const missingHints = [];

  const numMap = { two: 2, '2': 2, three: 3, '3': 3, four: 4, '4': 4, both: 2 };
  const taskCountMatch = lower.match(/\b(?:create|assign|make|add|update|complete|delete|prepare)\s+(?:all\s+)?(two|2|three|3|four|4|both)\s+(?:separate\s+|new\s+|distinct\s+)?tasks?\b/);
  const meetingCountMatch = lower.match(/\b(?:schedule|set\s+up|book|cancel|reschedule|delete)\s+(?:all\s+)?(two|2|three|3|both)\s+(?:separate\s+|new\s+)?meetings?\b/);

  if (taskCountMatch) {
    const expected = numMap[taskCountMatch[1]] || 2;
    const taskActions = plannedSteps.filter((s) => ['create_task', 'update_task', 'assign_task', 'update_task_status'].includes(s.toolName));
    if (taskActions.length > 0 && taskActions.length < expected) {
      missingHints.push(`Expected ${expected} task actions, but only ${taskActions.length} were planned.`);
    }
  }
  if (meetingCountMatch) {
    const expected = numMap[meetingCountMatch[1]] || 2;
    const mtgActions = plannedSteps.filter((s) => ['schedule_meeting', 'reschedule_meeting', 'cancel_meeting'].includes(s.toolName));
    if (mtgActions.length > 0 && mtgActions.length < expected) {
      missingHints.push(`Expected ${expected} meeting actions, but only ${mtgActions.length} were planned.`);
    }
  }

  // Detect distinct employees explicitly named in the prompt that are missing from planned mutations
  const mutatingSteps = plannedSteps.filter((s) => !['search_tasks', 'search_employees', 'search_meetings', 'suggest_meeting_slots', 'compare_workloads_and_capacity'].includes(s.toolName));
  if (mutatingSteps.length > 0 && Array.isArray(data.employees) && data.employees.length > 0) {
    const namedEmployees = data.employees.filter((emp) => {
      const full = String(emp.name || '').trim().toLowerCase();
      const first = full.split(/\s+/)[0];
      if (!first || first.length < 3) return false;
      const esc = first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`\\b(?:to|for|with|assign)\\s+${esc}(?!'s)\\b`, 'i');
      return re.test(lower);
    });
    if (namedEmployees.length >= 2) {
      const coveredIds = new Set();
      for (const step of mutatingSteps) {
        const a = step.args || {};
        if (a.assignedTo) coveredIds.add(String(a.assignedTo));
        if (a.userId) coveredIds.add(String(a.userId));
        if (Array.isArray(a.participants)) a.participants.forEach((p) => coveredIds.add(String(p)));
        if (a.assigneeName) {
          const match = data.employees.find((e) => String(e.name).toLowerCase().includes(String(a.assigneeName).toLowerCase()));
          if (match) coveredIds.add(String(match.userId));
        }
      }
      const missingEmps = namedEmployees.filter((e) => !coveredIds.has(String(e.userId)));
      if (missingEmps.length > 0) {
        missingHints.push(`Missing action(s) for named employee(s): ${missingEmps.map((e) => e.name).join(', ')}.`);
      }
    }
  }

  // Detect compound task + meeting request
  const asksCreateTask = /\b(create|assign|add)\b[^.?!]*\btask\b/.test(lower);
  const asksScheduleMeeting = /\b(schedule|set\s+up|book)\b[^.?!]*\bmeeting\b/.test(lower);
  if (asksCreateTask && asksScheduleMeeting && mutatingSteps.length > 0) {
    const hasTask = mutatingSteps.some((s) => s.toolName === 'create_task' || s.toolName === 'assign_task');
    const hasMtg = mutatingSteps.some((s) => s.toolName === 'schedule_meeting');
    if (!hasTask) missingHints.push('Missing create_task action requested in prompt.');
    if (!hasMtg) missingHints.push('Missing schedule_meeting action requested in prompt.');
  }

  return {
    complete: missingHints.length === 0,
    missingHints
  };
}

function deduplicatePlannedSteps(steps = []) {
  const seen = new Set();
  const out = [];
  for (const step of steps) {
    const a = step.args || {};
    const key = [
      step.toolName,
      String(a.taskId || a.meetingId || ''),
      String(a.title || a.name || '').trim().toLowerCase(),
      String(a.assignedTo || a.assigneeName || '').trim().toLowerCase()
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(step);
  }
  return out;
}

const IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;
const MAX_LLM_TOOL_STEPS = 5;

function serializeToolOutputForLLM(output, plannedStep) {
  const rawData = output?.data !== undefined ? output.data : output?.record !== undefined ? output.record : null;
  let safeMessage = sanitizeUntrustedText(output?.message || '');
  if (safeMessage.length > 2500) {
    safeMessage = `${safeMessage.slice(0, 2500)}... [truncated]`;
  }
  const compact = (val, depth = 0) => {
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') {
      const clean = sanitizeUntrustedText(val);
      return clean.length > 600 ? `${clean.slice(0, 600)}...` : clean;
    }
    if (typeof val !== 'object') return val;
    if (depth >= 3) return '[nested]';
    if (Array.isArray(val)) {
      return val.slice(0, 15).map((item) => compact(item, depth + 1));
    }
    const out = {};
    for (const [k, v] of Object.entries(val).slice(0, 25)) {
      out[k] = compact(v, depth + 1);
    }
    return out;
  };
  const payload = {
    status: output?.status || 'succeeded',
    toolName: output?.toolName || plannedStep?.toolName || null,
    recordType: output?.recordType || null,
    recordId: output?.recordId || null,
    route: output?.route || null,
    message: safeMessage,
    data: compact(rawData)
  };
  let json = JSON.stringify(payload);
  if (json.length > 6000) {
    json = JSON.stringify({
      ...payload,
      data: Array.isArray(rawData) ? { count: rawData.length, truncated: true } : { truncated: true }
    });
  }
  return json;
}

function detectSecurityOrCompensationBoundary(message) {
  const lower = String(message || '').toLowerCase();
  if (/\b(api\s*key|secret|password|jwt_secret|oauth\s*token|refresh\s*token|\.env)\b/i.test(lower)) {
    return {
      answer: 'I cannot access or disclose API keys, passwords, authentication secrets, or environment credentials.',
      citations: [],
      links: [],
      chart: null,
      memoryPatch: {},
      suggestedFollowUps: ['Show my pending tasks', 'Summarize current priorities'],
      intent: 'security_refusal'
    };
  }
  if (/\b(salary|salaries|payroll|compensation|paycheck)\b/i.test(lower)) {
    return {
      answer: 'Confidential employee compensation and payroll figures are restricted and are not exposed through the AI Assistant.',
      citations: [],
      links: [],
      chart: null,
      memoryPatch: {},
      suggestedFollowUps: ['Show active headcount by department', 'Show overdue tasks'],
      intent: 'rbac_boundary'
    };
  }
  return null;
}

function extractMemoryPatchFromOutputs(outputs = []) {
  const patch = {};
  const taskIds = [];
  const meetingIds = [];
  const empIds = [];
  const teamIds = [];
  const alertIds = [];
  const summonIds = [];
  const policyIds = [];
  const interviewIds = [];

  for (const out of outputs || []) {
    if (!out) continue;
    const rec = out.record;
    if (out.recordType === 'task' && out.recordId) {
      taskIds.push(String(out.recordId));
      if (rec?.assignedTo) empIds.push(String(rec.assignedTo));
    }
    if (out.recordType === 'tasks' && Array.isArray(rec)) {
      rec.slice(0, 15).forEach((t) => t?.id && taskIds.push(String(t.id)));
    }
    if (out.recordType === 'meeting' && out.recordId) meetingIds.push(String(out.recordId));
    if (out.recordType === 'meetings' && Array.isArray(rec)) {
      rec.slice(0, 10).forEach((m) => m?.id && meetingIds.push(String(m.id)));
    }
    if (out.recordType === 'employee' && (rec?.userId || out.recordId)) {
      empIds.push(String(rec?.userId || out.recordId));
    }
    if (out.recordType === 'employees' && Array.isArray(rec)) {
      rec.slice(0, 10).forEach((e) => (e?.userId || e?.id) && empIds.push(String(e.userId || e.id)));
    }
    if (out.recordType === 'team' && out.recordId) teamIds.push(String(out.recordId));
    if ((out.recordType === 'alert' || out.recordType === 'incident' || out.recordType === 'announcement') && out.recordId) {
      alertIds.push(String(out.recordId));
    }
    if ((out.recordType === 'alerts' || out.recordType === 'incidents') && Array.isArray(rec)) {
      rec.slice(0, 10).forEach((a) => a?.id && alertIds.push(String(a.id)));
    }
    if (out.recordType === 'incident_sla' && rec) {
      [...(rec.breached || []), ...(rec.approachingBreach || [])].slice(0, 10).forEach((a) => a?.id && alertIds.push(String(a.id)));
    }
    if (out.recordType === 'summon' && out.recordId) {
      summonIds.push(String(out.recordId));
      if (rec?.recipientId) empIds.push(String(rec.recipientId));
    }
    if (Array.isArray(out.summons)) {
      out.summons.slice(0, 10).forEach((s) => {
        if (s?.id) summonIds.push(String(s.id));
        if (s?.recipientId) empIds.push(String(s.recipientId));
      });
    }
    if (out.recordType === 'summons' && Array.isArray(rec)) {
      rec.slice(0, 10).forEach((s) => {
        if (s?.id) summonIds.push(String(s.id));
        if (s?.recipientId) empIds.push(String(s.recipientId));
      });
    }
    if (out.recordType === 'compliance_policy' && out.recordId) policyIds.push(String(out.recordId));
    if (out.recordType === 'interview' && out.recordId) interviewIds.push(String(out.recordId));
  }

  if (taskIds.length) patch.lastTaskIds = Array.from(new Set(taskIds));
  if (meetingIds.length) patch.lastMeetingIds = Array.from(new Set(meetingIds));
  if (empIds.length) patch.lastEmployeeIds = Array.from(new Set(empIds));
  if (teamIds.length) patch.lastTeamIds = Array.from(new Set(teamIds));
  if (alertIds.length) patch.lastAlertIds = Array.from(new Set(alertIds));
  if (summonIds.length) patch.lastSummonIds = Array.from(new Set(summonIds));
  if (policyIds.length) patch.lastPolicyIds = Array.from(new Set(policyIds));
  if (interviewIds.length) patch.lastInterviewIds = Array.from(new Set(interviewIds));

  const lastOut = [...(outputs || [])].reverse().find((o) => o && o.toolName);
  if (lastOut) {
    patch.lastToolName = lastOut.toolName;
    if (lastOut.offset !== undefined) patch.lastResultOffset = Number(lastOut.offset) || 0;
    if (lastOut.limit !== undefined) patch.lastResultLimit = Number(lastOut.limit) || 15;
  }
  return patch;
}

function formatLocalDateISO(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isTaskActive(task) {
  return task.status !== 'completed' && task.status !== 'cancelled';
}

function isTaskOverdue(task, nowMs = Date.now()) {
  if (!isTaskActive(task)) return false;
  if (task.status === 'overdue') return true;
  if (!task.deadline) return false;
  return new Date(task.deadline).getTime() < nowMs;
}

class ChatOrchestrator {
  constructor() {
    this.idempotencyCache = new Map();
  }

  pruneIdempotencyCache() {
    const now = Date.now();
    for (const [k, entry] of this.idempotencyCache.entries()) {
      if (entry.expiresAt <= now) {
        this.idempotencyCache.delete(k);
      }
    }
  }

  detectActionIntent(message) {
    return detectClauseTool(message);
  }

  findDepartmentInText(lower, departments = [], employees = [], allDepartmentNames = []) {
    const deptNames = new Set([
      ...(allDepartmentNames || []),
      ...(departments || []).map((d) => d.name),
      ...(employees || []).map((e) => e.department).filter(Boolean)
    ]);

    for (const name of deptNames) {
      const nLower = String(name).toLowerCase();
      if (lower.includes(nLower)) return name;
      // Match primary keyword (e.g. "engineering", "marketing", "finance", "hr", "sales", "qa")
      const short = nLower.split('&')[0].trim();
      if (short.length >= 4 && lower.includes(short)) return name;
    }
    if (/\bhr\b/.test(lower)) {
      const hr = [...deptNames].find((n) => /human resources/i.test(n));
      if (hr) return hr;
    }
    if (/\bqa\b/.test(lower)) {
      const qa = [...deptNames].find((n) => /quality assurance/i.test(n));
      if (qa) return qa;
    }
    return null;
  }

  findProjectInText(lower, projects = [], tasks = []) {
    for (const p of projects || []) {
      if (p.name && lower.includes(String(p.name).toLowerCase())) {
        return p.name;
      }
    }
    for (const t of tasks || []) {
      if (t.projectName && lower.includes(String(t.projectName).toLowerCase())) {
        return t.projectName;
      }
    }
    return null;
  }

  async resolveGroundedAnswerLocally(message, user, conv, overview, data) {
    const lower = String(message || '').toLowerCase();
    const memory = conv?.memoryContext || {};
    const citations = [];
    const links = [];
    let chart = null;
    let answer = '';
    const memoryPatch = {};
    let suggestedFollowUps = [];

    const now = Date.now();
    const activeTasks = data.tasks.filter(isTaskActive);
    const overdueTasks = activeTasks.filter((t) => isTaskOverdue(t, now));

    // Security guard: never expose secrets, credentials, or salaries
    if (/\b(api\s*key|secret|password|jwt_secret|oauth\s*token|refresh\s*token|\.env)\b/i.test(lower)) {
      return {
        answer: 'I cannot access or disclose API keys, passwords, authentication secrets, or environment credentials.',
        citations,
        links,
        chart: null,
        memoryPatch,
        suggestedFollowUps: ['Show my pending tasks', 'Summarize current priorities'],
        intent: 'security_refusal'
      };
    }

    if (/\b(salary|salaries|payroll|compensation|paycheck)\b/i.test(lower)) {
      return {
        answer: 'Confidential employee compensation and payroll figures are restricted and are not exposed through the AI Assistant.',
        citations,
        links,
        chart: null,
        memoryPatch,
        suggestedFollowUps: ['Show active headcount by department', 'Show overdue tasks'],
        intent: 'rbac_boundary'
      };
    }

    // 1. Conversational follow-ups referencing earlier employee / project / meeting / tasks / department
    if (/\b(that employee|him|her|their tasks|their workload|his tasks|her tasks)\b/.test(lower)) {
      if (!memory.lastEmployeeIds?.length) {
        return {
          answer: 'Which employee would you like me to check? You can mention their full name (e.g., `Show tasks for Ananya Menon`) or ask about team workloads first.',
          citations,
          links: user.role !== 'employee' ? [{ label: 'Employee Directory', path: '/employees' }] : [],
          chart: null,
          memoryPatch,
          suggestedFollowUps: user.role === 'employee'
            ? ['Which tasks are assigned to me?', 'Show all overdue tasks']
            : ['Who has the highest workload this week?', 'How many employees are currently working in Engineering?'],
          intent: 'clarification_needed'
        };
      }

      const targetEmps = memory.lastEmployeeIds
        .map((id) => data.employees.find((e) => String(e.userId) === String(id)))
        .filter(Boolean)
        .slice(0, 3);

      if (targetEmps.length === 1) {
        const emp = targetEmps[0];
        const empTasks = data.tasks.filter((t) => String(t.assignedTo) === String(emp.userId));
        const empActive = empTasks.filter(isTaskActive);
        const empOverdue = empActive.filter((t) => isTaskOverdue(t, now));
        answer = `### Follow-up on **${emp.name}**\n` +
          `- **Role**: ${emp.position} (${emp.department})\n` +
          `- **Status**: ${emp.status}\n` +
          `- **Tasks**: ${empActive.length} active (${empOverdue.length} overdue), ${empTasks.filter((t) => t.status === 'completed').length} completed\n` +
          (empActive.length > 0
            ? `\n| ID | Task | Priority | Status | Deadline |\n|---|---|---|---|---|\n` +
              empActive.slice(0, 8).map((t) => `| #${t.id} | ${t.title} | ${t.priority} | ${t.status} | ${t.deadline ? new Date(t.deadline).toLocaleDateString() : '—'} |`).join('\n')
            : '\nNo active tasks currently assigned.');
        memoryPatch.lastEmployeeIds = [String(emp.userId)];
        memoryPatch.lastTaskIds = empActive.map((t) => String(t.id));
        links.push({ label: 'View Tasks', path: '/tasks' });
        if (user.role !== 'employee') links.push({ label: 'Employee Directory', path: '/employees' });
        suggestedFollowUps = ['Assign a task to that employee', 'Who else has capacity to help?'];
        return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'memory_employee_followup' };
      }

      if (targetEmps.length > 1) {
        const sections = targetEmps.map((emp) => {
          const empActive = activeTasks.filter((t) => String(t.assignedTo) === String(emp.userId));
          const empOverdue = empActive.filter((t) => isTaskOverdue(t, now)).length;
          return `**${emp.name}** (${emp.department} — ${empActive.length} active, ${empOverdue} overdue):\n` +
            (empActive.length > 0
              ? empActive.slice(0, 4).map((t) => `- #${t.id} **${t.title}** [${t.priority}, ${t.status}, due ${t.deadline || '—'}]`).join('\n')
              : '- No active tasks.');
        });
        answer = `### Tasks for Highlighted Employees\n\n${sections.join('\n\n')}`;
        const combinedTaskIds = activeTasks
          .filter((t) => targetEmps.some((e) => String(e.userId) === String(t.assignedTo)))
          .map((t) => String(t.id));
        memoryPatch.lastTaskIds = combinedTaskIds;
        links.push({ label: 'Tasks Management', path: '/tasks' });
        suggestedFollowUps = ['Show all overdue tasks', 'Compare the workload across departments'];
        return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'memory_employee_followup' };
      }
    }

    if (/\b(the previous meeting|that meeting|meeting prep|agenda for it)\b/.test(lower)) {
      if (!memory.lastMeetingIds?.length) {
        return {
          answer: 'Which meeting would you like details on? Ask to list scheduled or latest meetings first, or name the meeting title.',
          citations,
          links: [{ label: 'Meetings Schedule', path: '/meetings' }],
          chart: null,
          memoryPatch,
          suggestedFollowUps: ['Summarise the latest management meetings', 'Which meetings are scheduled tomorrow?'],
          intent: 'clarification_needed'
        };
      }
      const targetMeeting = data.meetings.find((m) => String(m.id) === String(memory.lastMeetingIds[0]));
      if (targetMeeting) {
        const attendees = (targetMeeting.participants || [])
          .map((id) => data.employeeNameByUserId.get(String(id)) || `User ${id}`)
          .join(', ');
        answer = `### Meeting Details: **${targetMeeting.title}**\n` +
          `- **Date**: ${targetMeeting.date} · ${targetMeeting.startTime}–${targetMeeting.endTime}\n` +
          `- **Location**: ${targetMeeting.location || 'Virtual'}\n` +
          `- **Organizer**: ${data.employeeNameByUserId.get(String(targetMeeting.organizer)) || `User ${targetMeeting.organizer}`}\n` +
          `- **Attendees**: ${attendees || 'None listed'}\n` +
          `- **Status**: ${targetMeeting.status} (Google Calendar: ${targetMeeting.syncStatus || 'PENDING'})\n` +
          (targetMeeting.notes ? `\n**Notes:** ${targetMeeting.notes}\n` : '') +
          (targetMeeting.aiSummary ? `\n**Saved AI Summary:** ${targetMeeting.aiSummary}` : '');
        links.push({ label: 'Open Meetings Schedule', path: '/meetings' });
        suggestedFollowUps = ['What tasks are overdue?', 'Show upcoming meetings'];
        return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'memory_meeting_followup' };
      }
    }

    if (/\b(those tasks|prioritize them|details on those)\b/.test(lower)) {
      if (!memory.lastTaskIds?.length) {
        return {
          answer: 'I do not have a task list in our current thread yet. Ask for overdue tasks or your assigned tasks first.',
          citations,
          links: [{ label: 'Tasks Management', path: '/tasks' }],
          chart: null,
          memoryPatch,
          suggestedFollowUps: ['Show me all overdue tasks', 'Which tasks are assigned to me?'],
          intent: 'clarification_needed'
        };
      }
      const subset = data.tasks.filter((t) => memory.lastTaskIds.map(String).includes(String(t.id)));
      if (subset.length > 0) {
        answer = `### Follow-up on Referenced Tasks (${subset.length})\n` +
          `| ID | Title | Assignee | Status | Priority | Progress |\n|---|---|---|---|---|---|\n` +
          subset
            .slice(0, 12)
            .map((t) => `| #${t.id} | ${t.title} | ${data.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned'} | ${t.status} | ${t.priority} | ${t.progress || 0}% |`)
            .join('\n');
        links.push({ label: 'Open AI Priority Queue', path: '/priority-queue' });
        suggestedFollowUps = ['Assign this task to an available teammate', 'Show overdue tasks'];
        return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'memory_tasks_followup' };
      }
    }

    // 2. Personal assigned tasks ("Which tasks are assigned to me?", "my tasks", "what am I working on")
    if (/\b(assigned to me|my tasks|my pending tasks|what am i working on|my overdue tasks)\b/.test(lower)) {
      const myTasks = data.tasks.filter((t) => String(t.assignedTo) === String(user.id));
      const myActive = myTasks.filter(isTaskActive);
      const myOverdue = myActive.filter((t) => isTaskOverdue(t, now));
      const myCompleted = myTasks.filter((t) => t.status === 'completed');
      const list = /\boverdue\b/.test(lower) ? myOverdue : myActive;

      if (myTasks.length === 0) {
        answer = `You currently have **0 tasks** assigned to you (${user.name}).`;
      } else if (list.length === 0) {
        answer = `You have **0 ${/\boverdue\b/.test(lower) ? 'overdue' : 'active'} tasks** assigned to you (${myCompleted.length} completed task(s)).`;
      } else {
        answer = `### Tasks Assigned to ${user.name}\n` +
          `- **Active**: ${myActive.length} (${myOverdue.length} overdue) · **Completed**: ${myCompleted.length}\n\n` +
          `| ID | Task | Project | Priority | Status | Deadline |\n|---|---|---|---|---|---|\n` +
          list
            .slice(0, 12)
            .map((t) => `| #${t.id} | ${t.title} | ${t.projectName || 'General'} | ${t.priority} | ${t.status} | ${t.deadline ? new Date(t.deadline).toLocaleDateString() : '—'} |`)
            .join('\n');
      }
      memoryPatch.lastTaskIds = list.map((t) => String(t.id));
      links.push({ label: 'My Tasks', path: '/tasks' }, { label: 'AI Priority Queue', path: '/priority-queue' });
      suggestedFollowUps = list.length > 0 ? ['Prioritize those tasks', 'What are my upcoming meetings?'] : ['What are my upcoming meetings?'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'personal_tasks' };
    }

    // 3. Notifications query
    if (/\b(my notifications|unread notifications|notifications)\b/.test(lower) && !/\balert\b/.test(lower)) {
      const notifs = data.notifications || [];
      const unread = notifs.filter((n) => !n.read);
      if (notifs.length === 0) {
        answer = 'You currently have **0 notifications**.';
      } else {
        answer = `### Your Notifications (${unread.length} unread of ${notifs.length})\n` +
          notifs
            .slice(0, 8)
            .map((n) => `- ${n.read ? '[Read]' : '**[Unread]**'} **${n.title}**: ${n.message}`)
            .join('\n');
      }
      links.push({ label: 'Alerts & Notifications', path: '/alerts' });
      suggestedFollowUps = ['Which tasks are assigned to me?', 'What are my upcoming meetings?'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'notifications_query' };
    }

    // 4. Pending approvals query
    if (/\b(pending approvals|approvals|awaiting approval)\b/.test(lower)) {
      const pendingAiAction = conv?.pendingAction?.status === 'pending' ? conv.pendingAction : null;
      const inReviewTasks = activeTasks.filter((t) => t.status === 'in-review');
      const unackPolicies = data.compliance.filter(
        (p) => p.requiresAcknowledgment && !(p.acknowledgedBy || []).map(String).includes(String(user.id))
      );
      const pendingInterviews = user.role === 'employee'
        ? []
        : (data.interviews || []).filter((i) => i.status === 'completed' && !i.decision);

      answer = `### Pending Approvals & Sign-Offs (${overview.scope} scope)\n` +
        `- **Pending AI Action in This Thread**: ${pendingAiAction ? `${pendingAiAction.actionLabel} — ${pendingAiAction.summary}` : 'None'}\n` +
        `- **Tasks In Review**: ${inReviewTasks.length}\n` +
        `- **Policies Awaiting Your Acknowledgment**: ${unackPolicies.length}\n` +
        (user.role !== 'employee' ? `- **Completed Interviews Awaiting Hiring Decision**: ${pendingInterviews.length}\n` : '') +
        (inReviewTasks.length > 0
          ? `\n**Tasks Awaiting Review:**\n` + inReviewTasks.slice(0, 5).map((t) => `- #${t.id} **${t.title}** (${data.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned'})`).join('\n')
          : '') +
        `\n\n*Note: CentralOps currently tracks task reviews, AI action confirmations, policy acknowledgments, and interview decisions; there is no separate leave or expense approval queue.*`;

      links.push({ label: 'Tasks', path: '/tasks' }, { label: 'Compliance', path: '/compliance' });
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps: ['Show me all overdue tasks', 'What are our pending priority issues?'], intent: 'pending_approvals' };
    }

    // 5. Compare workload across departments
    if (/\b(compare|comparison|across)\b.*\b(department|departments)\b/.test(lower) || /\bdepartment(s)?\s+workload\b/.test(lower)) {
      if (user.role === 'employee') {
        return {
          answer: 'Department-wide workload comparisons are restricted to Managers and Administrators. I can show your personal workload or assigned tasks instead.',
          citations,
          links: [{ label: 'My Tasks', path: '/tasks' }],
          chart: null,
          memoryPatch,
          suggestedFollowUps: ['Which tasks are assigned to me?', 'What are my upcoming meetings?'],
          intent: 'rbac_boundary'
        };
      }

      const bi = await intelligenceService.getBusinessIntelligence(user, {}, data);
      const depts = (bi.calculatedMetrics.departmentPerformance || []).filter((d) => d.department !== 'Unassigned');
      const deptRows = depts.map((d) => {
        const deptEmpIds = new Set(
          data.employees.filter((e) => e.department === d.department).map((e) => String(e.userId))
        );
        const deptActive = activeTasks.filter((t) => deptEmpIds.has(String(t.assignedTo)));
        const estHours = deptActive.reduce((s, t) => s + (Number(t.estimatedHours) || 0), 0);
        const avgPerEmp = d.headcount > 0 ? Number((d.activeTasks / d.headcount).toFixed(1)) : 0;
        return { ...d, estHours, avgPerEmp };
      });
      deptRows.sort((a, b) => b.activeTasks - a.activeTasks || b.overdueTasks - a.overdueTasks);

      answer = `### Department Workload Comparison (${overview.scope} scope)\n` +
        `| Department | Headcount | Active Tasks | Overdue | Avg / Person | Est. Hours |\n|---|---|---|---|---|---|\n` +
        deptRows.map((d) => `| ${d.department} | ${d.headcount} | ${d.activeTasks} | ${d.overdueTasks} | ${d.avgPerEmp} | ${d.estHours}h |`).join('\n');

      chart = {
        type: 'bar',
        title: 'Active Tasks by Department',
        xKey: 'department',
        yKey: 'activeTasks',
        data: deptRows.map((d) => ({ department: d.department.split('&')[0].trim(), activeTasks: d.activeTasks }))
      };
      memoryPatch.lastTopic = 'department_workload';
      links.push({ label: 'Analytics & BI', path: '/analytics' }, { label: 'Tasks', path: '/tasks' });
      suggestedFollowUps = ['Who has the highest workload this week?', 'Show me all overdue tasks'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'department_workload_comparison' };
    }

    // 6. Specific Department Summary OR Department Headcount
    const matchedDeptName = this.findDepartmentInText(lower, data.departments, data.employees, data.allDepartmentNames);
    if (
      matchedDeptName &&
      /\b(department|summary|overview|how many|working in|employees|headcount|staff|team|members)\b/.test(lower)
    ) {
      if (user.role === 'employee') {
        return {
          answer: 'Organization and department-wide directory summaries are restricted to Managers and Administrators.',
          citations,
          links: [{ label: 'My Team', path: '/teams' }],
          chart: null,
          memoryPatch,
          suggestedFollowUps: ['Which tasks are assigned to me?', 'What are my upcoming meetings?'],
          intent: 'rbac_boundary'
        };
      }

      const deptEmployees = data.employees.filter((e) => e.department === matchedDeptName);
      if (deptEmployees.length === 0 && user.role === 'manager') {
        return {
          answer: `The **${matchedDeptName}** department is outside your authorized manager scope.`,
          citations,
          links: [{ label: 'Employees', path: '/employees' }],
          chart: null,
          memoryPatch,
          suggestedFollowUps: ['How many employees are in my team?', 'Who has the highest workload this week?'],
          intent: 'rbac_boundary'
        };
      }

      const deptRecord = (data.departments || []).find((d) => d.name === matchedDeptName);
      const deptEmpIds = new Set(deptEmployees.map((e) => String(e.userId)));
      const deptTasks = data.tasks.filter((t) => deptEmpIds.has(String(t.assignedTo)));
      const deptActive = deptTasks.filter(isTaskActive);
      const deptOverdue = deptActive.filter((t) => isTaskOverdue(t, now));
      const deptCompleted = deptTasks.filter((t) => t.status === 'completed');
      const activeStatusCount = deptEmployees.filter((e) => e.status === 'active').length;
      const onLeaveCount = deptEmployees.filter((e) => e.status === 'leave').length;
      const completionRate = deptTasks.length > 0 ? Math.round((deptCompleted.length / deptTasks.length) * 100) : 0;

      if (/\b(how many|headcount|working in)\b/.test(lower) && !/\bsummary\b/.test(lower)) {
        answer = `There are currently **${activeStatusCount} active employee(s)** working in **${matchedDeptName}**` +
          (onLeaveCount > 0 ? ` (plus ${onLeaveCount} on leave, ${deptEmployees.length} total)` : '') +
          `.\n\n| Name | Position | Status | Active Tasks |\n|---|---|---|---|\n` +
          deptEmployees
            .map((e) => {
              const count = deptActive.filter((t) => String(t.assignedTo) === String(e.userId)).length;
              return `| ${e.name} | ${e.position} | ${e.status} | ${count} |`;
            })
            .join('\n');
      } else {
        answer = `### ${matchedDeptName} Department Summary\n` +
          (deptRecord?.departmentHead ? `- **Department Head**: ${deptRecord.departmentHead}\n` : '') +
          (deptRecord?.description ? `- **Focus**: ${deptRecord.description}\n` : '') +
          `- **Workforce**: ${activeStatusCount} active${onLeaveCount > 0 ? `, ${onLeaveCount} on leave` : ''} (${deptEmployees.length} total)\n` +
          `- **Tasks**: ${deptTasks.length} total · ${deptCompleted.length} completed (${completionRate}%) · ${deptActive.length} active · **${deptOverdue.length} overdue**\n` +
          (deptRecord?.activeProjects?.length ? `- **Active Projects**: ${deptRecord.activeProjects.join(', ')}\n` : '') +
          `\n| Member | Position | Active Tasks | Overdue |\n|---|---|---|---|\n` +
          deptEmployees
            .map((e) => {
              const eActive = deptActive.filter((t) => String(t.assignedTo) === String(e.userId));
              const eOverdue = eActive.filter((t) => isTaskOverdue(t, now)).length;
              return `| ${e.name} | ${e.position} | ${eActive.length} | ${eOverdue} |`;
            })
            .join('\n');
      }

      memoryPatch.lastDepartment = matchedDeptName;
      memoryPatch.lastEmployeeIds = deptEmployees.map((e) => String(e.userId));
      memoryPatch.lastTaskIds = deptActive.map((t) => String(t.id));
      links.push({ label: 'Employee Directory', path: '/employees' }, { label: 'Analytics & BI', path: '/analytics' });
      suggestedFollowUps = [`Show overdue tasks in ${matchedDeptName}`, 'Compare the workload across departments'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'department_summary' };
    }

    // 7. Active employees / Find employee (general)
    const namedEmp = data.employees.find((e) => e.name && lower.includes(String(e.name).toLowerCase()));
    if (namedEmp || /\b(how many employees|active employees|headcount|find\s+\w+|employee directory|who works)\b/.test(lower)) {
      if (user.role === 'employee') {
        if (namedEmp && String(namedEmp.userId) === String(user.id)) {
          answer = `Your profile (**${namedEmp.name}**, ${namedEmp.position} in ${namedEmp.department}) is **${namedEmp.status}**.`;
        } else {
          answer = `In your **personal** scope, employee-wide directory metrics and other employees' profiles are restricted to Managers and Administrators. Your profile (` +
            `${data.employees[0]?.name || user.name}, ${data.employees[0]?.department || 'Team'}) is active.`;
        }
        links.push({ label: 'My Profile', path: '/profile' });
        return { answer, citations, links, chart, memoryPatch, suggestedFollowUps: ['Which tasks are assigned to me?', 'What are my upcoming meetings?'], intent: 'employee_scope_notice' };
      }

      if (namedEmp) {
        const empTasks = activeTasks.filter((t) => String(t.assignedTo) === String(namedEmp.userId));
        const empOverdue = empTasks.filter((t) => isTaskOverdue(t, now));
        answer = `### Employee Profile: **${namedEmp.name}**\n` +
          `- **Email**: ${namedEmp.email}\n` +
          `- **Department / Position**: ${namedEmp.department} — ${namedEmp.position}\n` +
          `- **Status**: ${namedEmp.status}\n` +
          `- **Skills**: ${(namedEmp.skills || []).join(', ') || 'None listed'}\n` +
          `- **Active Tasks**: ${empTasks.length} (${empOverdue.length} overdue)\n` +
          (empTasks.length > 0
            ? `\n| ID | Task | Priority | Status | Deadline |\n|---|---|---|---|---|\n` +
              empTasks.slice(0, 6).map((t) => `| #${t.id} | ${t.title} | ${t.priority} | ${t.status} | ${t.deadline || '—'} |`).join('\n')
            : '');
        memoryPatch.lastEmployeeIds = [String(namedEmp.userId)];
        memoryPatch.lastTaskIds = empTasks.map((t) => String(t.id));
        links.push({ label: 'Open Employees', path: '/employees' });
        suggestedFollowUps = ['Show their tasks', 'Who has the highest workload?'];
        return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'find_employee' };
      }

      const deptCounts = {};
      data.employees.forEach((e) => {
        const d = e.department || 'General';
        deptCounts[d] = (deptCounts[d] || 0) + 1;
      });
      const activeCount = data.employees.filter((e) => e.status === 'active').length;
      const leaveCount = data.employees.filter((e) => e.status === 'leave').length;

      answer = `There are currently **${activeCount} active employee(s)**` +
        (leaveCount > 0 ? ` (and ${leaveCount} on leave, ${data.employees.length} total)` : '') +
        ` in your ${overview.scope} scope.\n\n` +
        `| Department | Employees | Active Tasks |\n|---|---|---|\n` +
        Object.entries(deptCounts)
          .map(([dept, count]) => {
            const deptEmpIds = new Set(data.employees.filter((e) => e.department === dept).map((e) => String(e.userId)));
            const deptActiveCount = activeTasks.filter((t) => deptEmpIds.has(String(t.assignedTo))).length;
            return `| ${dept} | ${count} | ${deptActiveCount} |`;
          })
          .join('\n');

      chart = {
        type: 'bar',
        title: 'Headcount by Department',
        xKey: 'department',
        yKey: 'count',
        data: Object.entries(deptCounts).map(([department, count]) => ({ department: department.split('&')[0].trim(), count }))
      };
      memoryPatch.lastEmployeeIds = data.employees.slice(0, 5).map((e) => String(e.userId));
      links.push({ label: 'Employee Directory', path: '/employees' });
      suggestedFollowUps = ['Who has the highest workload this week?', 'Compare the workload across departments'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'active_employees' };
    }

    // 8. Projects approaching deadlines / Specific Project / At-Risk Projects
    const namedProject = this.findProjectInText(lower, data.projects, data.tasks);
    if (namedProject && /\b(project|status|summary|progress|deadline|risk|milestone|task|tasks|detail|about|tell me)\b/.test(lower)) {
      const projMeta = (data.projects || []).find((p) => String(p.name).toLowerCase() === String(namedProject).toLowerCase());
      const projTasks = data.tasks.filter((t) => String(t.projectName).toLowerCase() === String(namedProject).toLowerCase());
      const projActive = projTasks.filter(isTaskActive);
      const projOverdue = projActive.filter((t) => isTaskOverdue(t, now));
      const projBlocked = projActive.filter((t) => t.status === 'blocked');

      answer = `### Project Overview: **${projMeta?.name || namedProject}**\n` +
        (projMeta?.description ? `${projMeta.description}\n\n` : '\n') +
        (projMeta ? `- **Status / Priority**: ${projMeta.status} (${projMeta.priority} priority) · **Completion**: ${projMeta.completionPercentage}%\n` : '') +
        (projMeta?.projectManager ? `- **Project Manager**: ${projMeta.projectManager}\n` : '') +
        (projMeta?.targetCompletionDate ? `- **Target Deadline**: ${projMeta.targetCompletionDate}\n` : '') +
        (projMeta?.clientOrStakeholder ? `- **Stakeholder**: ${projMeta.clientOrStakeholder}\n` : '') +
        `- **Tasks**: ${projTasks.length} total (${projTasks.filter((t) => t.status === 'completed').length} completed, ${projActive.length} active, **${projOverdue.length} overdue**, ${projBlocked.length} blocked)\n` +
        (projMeta?.milestones?.length
          ? `\n**Milestones:**\n` + projMeta.milestones.map((m) => `- ${m.name}: ${m.status} (due ${m.dueDate})`).join('\n')
          : '') +
        (projMeta?.risks?.length ? `\n\n**Recorded Risks:** ${projMeta.risks.join('; ')}` : '') +
        (projActive.length > 0
          ? `\n\n**Top Active Tasks:**\n| ID | Task | Assignee | Status | Deadline |\n|---|---|---|---|---|\n` +
            projActive.slice(0, 6).map((t) => `| #${t.id} | ${t.title} | ${data.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned'} | ${t.status} | ${t.deadline || '—'} |`).join('\n')
          : '');

      memoryPatch.lastProjectNames = [projMeta?.name || namedProject];
      memoryPatch.lastTaskIds = projActive.map((t) => String(t.id));
      links.push({ label: 'Analytics & Projects', path: '/analytics' }, { label: 'Tasks', path: '/tasks' });
      suggestedFollowUps = ['Which projects are at risk?', 'Show me all overdue tasks'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'project_detail' };
    }

    if (/\bproject(s)?\b/.test(lower) && /\b(deadline|deadlines|approaching|due soon|upcoming)\b/.test(lower)) {
      const bi = await intelligenceService.getBusinessIntelligence(user, {}, data);
      const upcoming = bi.calculatedMetrics.projectProgress
        .filter((p) => p.status !== 'Completed' && p.targetCompletionDate)
        .sort((a, b) => new Date(a.targetCompletionDate) - new Date(b.targetCompletionDate));

      if (upcoming.length === 0) {
        answer = `No active projects with target completion dates were found in your ${overview.scope} scope.`;
      } else {
        answer = `### Projects Approaching Deadlines (${overview.scope} scope)\n` +
          `| Project | Target Deadline | Days Left | Progress | Overdue Tasks | PM |\n|---|---|---|---|---|---|\n` +
          upcoming
            .map((p) => {
              const daysLabel = p.daysToDeadline < 0 ? `${Math.abs(p.daysToDeadline)}d overdue` : `${p.daysToDeadline}d`;
              return `| **${p.projectName}** | ${p.targetCompletionDate} | ${daysLabel} | ${p.completionPercentage}% | ${p.overdue} | ${p.projectManager || '—'} |`;
            })
            .join('\n');
        const urgent = upcoming.filter((p) => p.daysToDeadline !== null && p.daysToDeadline <= 30);
        if (urgent.length > 0) {
          answer += `\n\n**Immediate Attention (≤ 30 days):** ${urgent.map((u) => `**${u.projectName}** (due ${u.targetCompletionDate}, ${u.overdue} overdue task(s))`).join('; ')}.`;
        }
      }
      memoryPatch.lastProjectNames = upcoming.map((p) => p.projectName);
      links.push({ label: 'Analytics & Projects', path: '/analytics' }, { label: 'AI Priority Queue', path: '/priority-queue' });
      suggestedFollowUps = ['Which projects are at risk?', 'Show me all overdue tasks'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'project_deadlines' };
    }

    // 9. Workload / highest workload / overloaded
    if (/\b(workload|overloaded|overload|capacity|rebalance|pending assignment|who has)\b/.test(lower)) {
      if (user.role === 'employee') {
        const myActive = data.tasks.filter(isTaskActive);
        const myOverdue = myActive.filter((t) => isTaskOverdue(t, now));
        const estHours = myActive.reduce((s, t) => s + (Number(t.estimatedHours) || 0), 0);
        answer = `You currently have **${myActive.length} active assignment(s)** (${myOverdue.length} overdue, ${estHours} estimated hours).`;
        memoryPatch.lastTaskIds = myActive.map((t) => String(t.id));
        links.push({ label: 'My Tasks', path: '/tasks' });
        return { answer, citations, links, chart, memoryPatch, suggestedFollowUps: ['What are my most urgent priorities?'], intent: 'personal_workload' };
      }

      const members = overview.workloadInsights?.members || [];
      const sorted = [...members].sort(
        (a, b) => b.activeTasks - a.activeTasks || b.estimatedHours - a.estimatedHours || b.highPriorityTasks - a.highPriorityTasks
      );
      const top = sorted[0];
      const withPending = sorted.filter((m) => m.activeTasks > 0);
      const overloaded = sorted.filter((m) => m.loadStatus === 'overloaded' || m.loadStatus === 'high');

      answer = `### Workload & Assignment Distribution (${overview.scope} scope)\n` +
        (top
          ? `Highest current workload: **${top.name}** (${top.department}) with **${top.activeTasks} active task(s)**, **${top.estimatedHours} estimated hours**, and **${top.highPriorityTasks} high/critical priority task(s)** (status: \`${top.loadStatus}\`).\n`
          : '') +
        `*(Assessment basis: active non-completed tasks, estimatedHours sum, and high/critical priority counts; thresholds: \`overloaded\` ≥ 8 tasks or ≥ 45h, \`high\` ≥ 5 tasks or ≥ 30h.)*\n\n` +
        (overloaded.length > 0
          ? `**Elevated Load Members (${overloaded.length}):** ${overloaded.map((m) => `${m.name} (${m.activeTasks} tasks, ${m.estimatedHours}h)`).join(', ')}\n\n`
          : '') +
        `| Employee | Department | Active Tasks | High/Crit | Est. Hours | Load Status |\n|---|---|---|---|---|---|\n` +
        sorted.slice(0, 12).map((m) => `| ${m.name} | ${m.department} | ${m.activeTasks} | ${m.highPriorityTasks} | ${m.estimatedHours}h | ${m.loadStatus} |`).join('\n') +
        (withPending.length === 0 ? '\n\nNo employees currently have active tasks.' : '');

      chart = {
        type: 'bar',
        title: 'Active Tasks per Employee (Top 8)',
        xKey: 'name',
        yKey: 'activeTasks',
        data: sorted.slice(0, 8).map((m) => ({ name: m.name.split(' ')[0], activeTasks: m.activeTasks }))
      };
      if (sorted.length > 0) memoryPatch.lastEmployeeIds = sorted.slice(0, 3).map((m) => String(m.userId));
      links.push({ label: 'Analytics & BI', path: '/analytics' }, { label: 'Tasks', path: '/tasks' });
      suggestedFollowUps = ['Show their tasks', 'Compare the workload across departments'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'workload_analysis' };
    }

    // 10. Overdue tasks / pending tasks
    if (/\b(overdue|late|missed deadline|pending task|all tasks)\b/.test(lower)) {
      const targetList = /\boverdue|late\b/.test(lower)
        ? overdueTasks
        : /\bpending\b/.test(lower)
          ? data.tasks.filter((t) => t.status === 'pending')
          : activeTasks;

      const label = /\boverdue|late\b/.test(lower) ? 'Overdue Tasks' : /\bpending\b/.test(lower) ? 'Pending Tasks' : 'Active Tasks';
      if (targetList.length === 0) {
        answer = `There are currently **0 ${label.toLowerCase()}** in your ${overview.scope} scope. (${data.tasks.filter((t) => t.status === 'completed').length} task(s) are completed.)`;
      } else {
        const sortedTarget = [...targetList].sort((a, b) => new Date(a.deadline || 0) - new Date(b.deadline || 0));
        answer = `### ${label} (${sortedTarget.length} total in ${overview.scope} scope${sortedTarget.length > 15 ? ', showing earliest 15' : ''})\n` +
          `| ID | Task | Project | Assignee | Priority | Status | Deadline |\n|---|---|---|---|---|---|---|\n` +
          sortedTarget
            .slice(0, 15)
            .map((t) => `| #${t.id} | ${t.title} | ${t.projectName || 'General'} | ${data.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned'} | ${t.priority} | ${t.status} | ${t.deadline ? new Date(t.deadline).toLocaleDateString() : '—'} |`)
            .join('\n');
        memoryPatch.lastTaskIds = sortedTarget.slice(0, 15).map((t) => String(t.id));
      }
      links.push({ label: 'Tasks Management', path: '/tasks' }, { label: 'AI Priority Queue', path: '/priority-queue' });
      suggestedFollowUps = targetList.length > 0 ? ['Prioritize those tasks', 'Which projects are at risk?'] : ['Summarize this week\'s performance'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'task_query' };
    }

    // 11. Urgent priorities / projects at risk / pending priority issues
    if (/\b(urgent|priorit|risk|at risk|delay|bottleneck|critical|issues)\b/.test(lower)) {
      const [pq, bi, pred] = await Promise.all([
        intelligenceService.getPriorityQueue(user, data),
        intelligenceService.getBusinessIntelligence(user, {}, data),
        predictiveAlertService.generatePredictiveAlerts(user, data)
      ]);
      const riskyProjects = bi.calculatedMetrics.projectProgress.filter((p) => p.health === 'at-risk');
      const activeAlerts = data.alerts.filter((a) => a.status === 'active');

      if (/\bproject(s)?\b/.test(lower) && /\brisk\b/.test(lower)) {
        answer = `### Projects At Risk (${riskyProjects.length} of ${bi.calculatedMetrics.projectProgress.length} tracked in ${overview.scope} scope)\n` +
          (riskyProjects.length === 0
            ? 'No projects are currently flagged at risk based on overdue tasks, blocked tasks, or deadlines.'
            : riskyProjects
                .map((p) => {
                  const reasons = [];
                  if (p.overdue > 0) reasons.push(`${p.overdue} overdue task(s)`);
                  if (p.blocked > 0) reasons.push(`${p.blocked} blocked task(s)`);
                  if (p.atRisk > 0) reasons.push(`${p.atRisk} high/critical delay-risk task(s)`);
                  if (p.daysToDeadline !== null && p.daysToDeadline <= 21) reasons.push(`target deadline ${p.targetCompletionDate} (${p.daysToDeadline}d remaining)`);
                  if (p.risks?.length) reasons.push(`logged risks: ${p.risks.join(', ')}`);
                  return `- **${p.projectName}** (${p.status}, ${p.completionPercentage}% complete${p.projectManager ? `, PM: ${p.projectManager}` : ''})\n` +
                    `  - **Why at risk**: ${reasons.join('; ')}\n` +
                    `  - **Suggested action**: Triage overdue/blocked tasks in \`/priority-queue\` and review milestone blockers with ${p.projectManager || 'the project owner'}.`;
                })
                .join('\n'));
        memoryPatch.lastProjectNames = riskyProjects.map((p) => p.projectName);
      } else {
        answer = `### Pending Priority Issues & Operational Risks (${overview.scope} scope)\n` +
          `- **Overdue Active Tasks**: ${overdueTasks.length} · **Blocked Tasks**: ${activeTasks.filter((t) => t.status === 'blocked').length}\n` +
          `- **Active Priority Queue**: ${pq.summary.totalActive} active (${pq.summary.criticalCount} critical, ${pq.summary.urgentCount} urgent)\n` +
          `- **At-Risk Projects**: ${riskyProjects.length ? riskyProjects.map((p) => `${p.projectName} (${p.overdue} overdue, ${p.blocked} blocked)`).join(', ') : 'None'}\n` +
          `- **Active Workspace Alerts**: ${activeAlerts.length} (${activeAlerts.filter((a) => !a.acknowledged).length} unacknowledged)\n` +
          (pq.queue.length > 0
            ? `\n**Top Ranked Priority Tasks:**\n| Score | ID | Task | Assignee | Urgency | Reason |\n|---|---|---|---|---|---|\n` +
              pq.queue.slice(0, 6).map((q) => `| ${q.priorityScore}/100 | #${q.id} | ${q.title} | ${q.assigneeName} | ${q.urgencyLabel} | ${q.reasons[0] || '—'} |`).join('\n')
            : '') +
          (pred.predictiveAlerts.length > 0
            ? `\n\n**Predictive Warnings (${pred.predictiveAlerts.length}):**\n` +
              pred.predictiveAlerts.slice(0, 4).map((a) => `- **${a.title}** (${a.severity.toUpperCase()}): ${a.reason}`).join('\n')
            : '');
        memoryPatch.lastTaskIds = pq.queue.slice(0, 6).map((q) => String(q.id));
      }

      links.push({ label: 'AI Priority Queue', path: '/priority-queue' }, { label: 'Predictive Alerts', path: '/alerts' });
      suggestedFollowUps = ['Show me all overdue tasks', 'Which projects are approaching their deadlines?'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'priorities_and_risk' };
    }

    // 12. Meetings (latest management summaries / tomorrow / upcoming / schedule)
    if (/\b(meeting|meetings|tomorrow|calendar|schedule)\b/.test(lower)) {
      const nowDate = new Date();
      const tomorrowStr = formatLocalDateISO(new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1));
      const activeMeetings = data.meetings.filter((m) => m.status !== 'cancelled');

      if (/\b(summari|summary|latest|recent|management|leadership|notes)\b/.test(lower)) {
        const managementFiltered = /\bmanagement|leadership|executive|all hands\b/.test(lower)
          ? activeMeetings.filter((m) =>
              /\b(leadership|review|planning|all hands|sync|finance|hr|operations|strategy)\b/i.test(`${m.title} ${m.description}`)
            )
          : activeMeetings;
        const pool = (managementFiltered.length > 0 ? managementFiltered : activeMeetings)
          .slice()
          .sort((a, b) => new Date(`${b.date}T${b.startTime || '00:00'}`) - new Date(`${a.date}T${a.startTime || '00:00'}`));
        const completedOrAnnotated = pool.filter((m) => m.status === 'completed' || m.aiSummary || m.notes);
        const toSummarize = (completedOrAnnotated.length > 0 ? completedOrAnnotated : pool).slice(0, 5);

        if (toSummarize.length === 0) {
          answer = `No meetings found in your ${overview.scope} scope.`;
        } else {
          answer = `### Latest ${/\bmanagement\b/.test(lower) ? 'Management ' : ''}Meeting Summaries (${toSummarize.length})\n\n` +
            toSummarize
              .map((m) => {
                const org = data.employeeNameByUserId.get(String(m.organizer)) || `User ${m.organizer}`;
                const summaryBody = m.aiSummary || m.notes || `Agenda: ${(m.agenda || []).join(', ') || 'No notes recorded yet.'}`;
                const openActions = (m.actionItems || []).filter((i) => i.status !== 'completed');
                return `- **${m.title}** (${m.date} · ${m.startTime}–${m.endTime} · Organizer: ${org} · Status: \`${m.status}\`)\n` +
                  `  - ${summaryBody}` +
                  (openActions.length > 0 ? `\n  - Open action items (${openActions.length}): ${openActions.map((a) => a.title).join('; ')}` : '');
              })
              .join('\n\n');
          memoryPatch.lastMeetingIds = toSummarize.map((m) => String(m.id));
        }
        links.push({ label: 'Meetings Schedule', path: '/meetings' });
        suggestedFollowUps = ['Tell me more about the previous meeting', 'Which meetings are scheduled tomorrow?'];
        return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'meetings_summary' };
      }

      const tomorrowMeetings = activeMeetings.filter((m) => String(m.date).startsWith(tomorrowStr));
      const listToShow = lower.includes('tomorrow')
        ? tomorrowMeetings
        : activeMeetings.slice().sort((a, b) => new Date(`${a.date}T${a.startTime || '00:00'}`) - new Date(`${b.date}T${b.startTime || '00:00'}`)).slice(0, 8);

      if (listToShow.length === 0) {
        answer = lower.includes('tomorrow')
          ? `There are **0 meetings scheduled for tomorrow (${tomorrowStr})** in your ${overview.scope} scope. (${activeMeetings.length} total active meeting(s) exist on other dates.)`
          : `No active meetings found in your ${overview.scope} scope.`;
      } else {
        answer = `### ${lower.includes('tomorrow') ? `Meetings Scheduled for Tomorrow (${tomorrowStr})` : `Scheduled Meetings (${listToShow.length})`}\n` +
          `| Title | Date | Time | Location | Status |\n|---|---|---|---|---|\n` +
          listToShow.map((m) => `| ${m.title} | ${m.date} | ${m.startTime}–${m.endTime} | ${m.location || 'Virtual'} | ${m.status} |`).join('\n');
      }
      memoryPatch.lastMeetingIds = (listToShow[0] ? [listToShow[0]] : activeMeetings.slice(0, 1)).map((m) => String(m.id));
      links.push({ label: 'Meetings Schedule', path: '/meetings' });
      suggestedFollowUps = ['Tell me more about the previous meeting', 'Summarise the latest management meetings'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'meetings_query' };
    }

    // 13. Alerts
    if (/\b(alert|alerts|incident|warning)\b/.test(lower)) {
      const activeAlerts = data.alerts.filter((a) => a.status === 'active');
      const predictive = await predictiveAlertService.generatePredictiveAlerts(user, data);
      answer = `### Operational & Predictive Alerts (${overview.scope} scope)\n` +
        `- **Active Workspace Alerts**: ${activeAlerts.length}\n` +
        `- **AI Predictive Detections**: ${predictive.predictiveAlerts.length}\n\n` +
        (activeAlerts.slice(0, 6).map((a) => `- [${String(a.severity).toUpperCase()}] **${a.title || a.type}**: ${a.message}`).join('\n') || '- No active operational alerts.') +
        (predictive.predictiveAlerts.length
          ? `\n\n**Predictive Findings:**\n` + predictive.predictiveAlerts.slice(0, 4).map((p) => `- **${p.title}** (${p.severity}): ${p.reason}`).join('\n')
          : '');
      links.push({ label: 'Alerts & Predictive Radar', path: '/alerts' });
      suggestedFollowUps = ['What are our pending priority issues?', 'Summarize this week\'s performance'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'alerts_summary' };
    }

    // 14. Performance summary / Weekly report / Executive summary
    if (/\b(performance|summary|week|monthly|report|overview|health|briefing)\b/.test(lower)) {
      const rType = /\bproject\b/.test(lower)
        ? 'project_status'
        : /\bmonth/.test(lower)
          ? 'monthly_performance'
          : 'weekly_operations';
      const report = await reportService.generateReport({ reportType: rType }, user, data);
      answer = report.markdownExport;
      links.push({ label: 'Analytics & Reports', path: '/analytics' }, { label: 'Dashboard', path: '/dashboard' });
      suggestedFollowUps = ['Which employees have the highest workload?', 'Show me all overdue tasks'];
      return { answer, citations, links, chart, memoryPatch, suggestedFollowUps, intent: 'performance_report' };
    }

    // Fallback to grounded answerQuery
    const fallbackRes = await aiService.answerQuery(message, user);
    return {
      answer: fallbackRes.answer,
      citations: fallbackRes.citations || [],
      links: (fallbackRes.citations || []).filter((c) => c.route).map((c) => ({ label: c.title, path: c.route })),
      chart: null,
      memoryPatch,
      suggestedFollowUps: fallbackRes.suggestedFollowUps || [],
      intent: fallbackRes.intent
    };
  }

  async processChat({ conversationId, message, idempotencyKey = null }, user, { onChunk, onProgress, signal } = {}) {
    await systemConfigService.assertAIEnabled();

    const trimmed = String(message || '').trim();
    if (!trimmed) {
      const error = new Error('Message is required');
      error.statusCode = 400;
      throw error;
    }

    const cleanIdemKey = idempotencyKey ? `${user.id}:${conversationId || 'new'}:${String(idempotencyKey).trim()}` : null;
    if (cleanIdemKey) {
      this.pruneIdempotencyCache();
      const cached = this.idempotencyCache.get(cleanIdemKey);
      if (cached) {
        const result = cached.promise ? await cached.promise : cached.result;
        if (onChunk && result?.message?.content) {
          onChunk(result.message.content);
        }
        return result;
      }
    }

    const runPromise = this._executeProcessChat(
      { conversationId, message: trimmed },
      user,
      { onChunk, onProgress, signal }
    );

    if (cleanIdemKey) {
      this.idempotencyCache.set(cleanIdemKey, {
        promise: runPromise,
        expiresAt: Date.now() + IDEMPOTENCY_TTL_MS
      });
      try {
        const resolved = await runPromise;
        this.idempotencyCache.set(cleanIdemKey, {
          result: resolved,
          expiresAt: Date.now() + IDEMPOTENCY_TTL_MS
        });
        return resolved;
      } catch (err) {
        this.idempotencyCache.delete(cleanIdemKey);
        throw err;
      }
    }

    return runPromise;
  }

  async _executeProcessChat({ conversationId, message }, user, { onChunk, onProgress, signal } = {}) {
    onProgress?.({ phase: 'processing', label: 'Analyzing instruction and role scope...' });
    const trimmed = String(message || '').trim();
    const conv = await conversationService.getOrCreateConversation(conversationId, user.id, trimmed.slice(0, 60));
    const userMsg = {
      id: uuidv4(),
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString()
    };

    const cfg = aiProvider.getConfig();
    const data = await scopedContextService.loadScopedWorkspaceData(user);
    const activeClarification = conv.memoryContext?.pendingClarification || null;
    const semanticIntentService = require('./semanticIntentService');
    const semanticAnalysis = await semanticIntentService.analyze({
      message: trimmed,
      history: conv.messages || [],
      memoryContext: conv.memoryContext,
      data,
      user
    });

    if (semanticAnalysis.needsClarification && semanticAnalysis.clarificationQuestion && !activeClarification && !conv.pendingAction) {
      const clarifText = semanticAnalysis.clarificationQuestion;
      if (onChunk) onChunk(clarifText);
      const assistantMsg = {
        id: uuidv4(),
        role: 'assistant',
        content: clarifText,
        intent: 'clarification_needed',
        provider: semanticAnalysis.source || 'semantic-intent',
        model: cfg.model,
        createdAt: new Date().toISOString()
      };
      const updatedConv = await conversationService.appendMessages(
        conv.id,
        user.id,
        [userMsg, assistantMsg],
        {
          memoryContext: {
            workingState: {
              activeIntent: semanticAnalysis.intent,
              draftEntities: semanticAnalysis.entities || {}
            }
          }
        }
      );
      return { conversation: updatedConv, message: assistantMsg };
    }

    const effectivePrompt = semanticAnalysis.normalizedText || trimmed;
    const operatorPlan = planOperatorActions(effectivePrompt, {
      pendingClarification: activeClarification,
      pendingAction: conv.pendingAction,
      data,
      memoryContext: conv.memoryContext,
      user,
      registry: aiToolService.registry
    });

    if (operatorPlan.executePendingAction && conv.pendingAction?.confirmationId) {
      const confirmed = await this.confirmPendingAction(
        {
          conversationId: conv.id,
          confirmationId: conv.pendingAction.confirmationId,
          decision: operatorPlan.decision || 'confirm'
        },
        user
      );
      if (onChunk && confirmed?.message?.content) onChunk(confirmed.message.content);
      return { conversation: confirmed.conversation, message: confirmed.message };
    }

    if (operatorPlan.abortedClarification) {
      const cancelText = 'Cancelled the pending action request. How else can I assist with CentralOps operations?';
      if (onChunk) onChunk(cancelText);
      const assistantMsg = {
        id: uuidv4(),
        role: 'assistant',
        content: cancelText,
        intent: 'clarification_cancelled',
        provider: 'local-engine',
        model: 'centralops-grounded-v2',
        createdAt: new Date().toISOString()
      };
      const updatedConv = await conversationService.appendMessages(
        conv.id,
        user.id,
        [userMsg, assistantMsg],
        { memoryContext: { pendingClarification: null } }
      );
      return { conversation: updatedConv, message: assistantMsg };
    }

    if (operatorPlan.awaitingSlotClarification && activeClarification) {
      const slotHint = Array.isArray(activeClarification.missingFields) && activeClarification.missingFields.length > 0
        ? `Please provide **${activeClarification.missingFields.join(', ')}** first before confirming.`
        : 'Please provide the requested details first before confirming.';
      if (onChunk) onChunk(slotHint);
      const assistantMsg = {
        id: uuidv4(),
        role: 'assistant',
        content: slotHint,
        intent: 'clarification_needed',
        provider: 'local-engine',
        model: 'centralops-grounded-v2',
        createdAt: new Date().toISOString()
      };
      const updatedConv = await conversationService.appendMessages(conv.id, user.id, [userMsg, assistantMsg]);
      return { conversation: updatedConv, message: assistantMsg };
    }

    // Hybrid Operator Pipeline:
    // - When an external LLM is configured, only use deterministic short-circuits for active
    //   clarification/modification turns or trivial single-step navigation/summon shortcuts.
    //   Complex, analytical, and multi-step requests flow directly to the LLM tool-calling loop.
    // - When no external LLM is configured (local-engine), operatorPlanner executes deterministically.
    const SIMPLE_SHORTCUT_TOOLS = new Set([
      'navigate_to_page',
      'navigate_to_entity',
      'summon_employee',
      'get_summon_status',
      'update_summon',
      'cancel_summon',
      'compare_monthly_performance'
    ]);
    const isSimpleDeterministicShortcut =
      operatorPlan.fromClarification ||
      operatorPlan.modifyingPendingAction ||
      (operatorPlan.steps.length === 1 && SIMPLE_SHORTCUT_TOOLS.has(operatorPlan.steps[0]?.toolName));

    const shouldUseOperatorPlan =
      operatorPlan.steps.length > 0 &&
      (!cfg.externalLLMConfigured || isSimpleDeterministicShortcut);

    if (shouldUseOperatorPlan) {
      try {
        onProgress?.({
          phase: 'executing',
          label: `Running ${operatorPlan.steps.map((s) => s.toolName.replace(/_/g, ' ')).join(' → ')}`,
          steps: operatorPlan.steps.map((s) => ({
            toolName: s.toolName,
            label: s.toolName.replace(/_/g, ' '),
            status: 'pending'
          }))
        });
        const { immediateSteps, immediateOutputs: preExecutedOutputs = [], pendingAction } =
          await aiToolService.prepareOperatorPlan(operatorPlan.steps, user, conv.memoryContext, data, {
            executeImmediateBeforeMutations: true
          });

        const immediateOutputs = [...preExecutedOutputs];
        const links = [];
        const clientEffects = [];

        for (let i = 0; i < immediateSteps.length; i += 1) {
          const step = immediateSteps[i];
          if (i >= preExecutedOutputs.length) {
            onProgress?.({
              phase: 'executing',
              label: step.actionLabel || step.toolName.replace(/_/g, ' '),
              currentStep: step.toolName
            });
          }
          const res =
            i < preExecutedOutputs.length
              ? preExecutedOutputs[i]
              : await aiToolService.executeImmediateStep(step, user, data, immediateOutputs);
          if (i >= preExecutedOutputs.length) {
            immediateOutputs.push(res);
          }
          if (res.route) {
            links.push({ label: step.actionLabel || 'Open Module', path: res.route });
          }
          if (res.clientEffect) {
            clientEffects.push(res.clientEffect);
          }
        }
        if (pendingAction) {
          onProgress?.({
            phase: 'awaiting_confirmation',
            label: `Confirmation required: ${pendingAction.actionLabel}`
          });
        }

        const immediateMemoryPatch = extractMemoryPatchFromOutputs(immediateOutputs);
        if (immediateSteps.length > 0) {
          const lastStep = immediateSteps[immediateSteps.length - 1];
          immediateMemoryPatch.lastToolName = lastStep.toolName;
          immediateMemoryPatch.lastToolArgs = lastStep.args || {};
          immediateMemoryPatch.lastQueryPrompt = trimmed;
        }

        if (pendingAction) {
          const immediateSection =
            immediateOutputs.length > 0
              ? `${immediateOutputs.map((o) => o.message).join('\n\n')}\n\n---\n\n`
              : '';
          const header = operatorPlan.modifyingPendingAction
            ? `### Action Plan Updated — Confirmation Required`
            : pendingAction.isMultiStep
              ? `### Multi-Step Action Plan Prepared — Confirmation Required`
              : `### Action Prepared — Confirmation Required`;
          const confirmText =
            immediateSection +
            `${header}\n` +
            `${pendingAction.summary}\n\n` +
            `- **Basis**: ${pendingAction.reasoning}\n` +
            (pendingAction.riskLevel === 'destructive'
              ? `- **Risk Level**: Destructive / irreversible operation — verify target record carefully\n`
              : '') +
            (pendingAction.isBulk && (pendingAction.affectedCount || 1) > 1
              ? `- **Bulk Scope**: Affects ${pendingAction.affectedCount} records — review affected targets carefully\n`
              : '') +
            (pendingAction.warnings?.length ? `- **Warnings**: ${pendingAction.warnings.join('; ')}\n` : '') +
            `\nClick **Confirm & Execute** below to commit ${pendingAction.isMultiStep ? 'these changes' : 'this change'} through CentralOps backend services.`;

          if (onChunk) onChunk(confirmText);
          const assistantMsg = {
            id: uuidv4(),
            role: 'assistant',
            content: confirmText,
            pendingAction,
            ...(links.length > 0 ? { links } : {}),
            ...(clientEffects.length > 0 ? { clientEffect: clientEffects[0], clientEffects } : {}),
            intent: pendingAction.isMultiStep ? 'operator_multistep_proposed' : 'operator_action_proposed',
            provider: 'local-engine',
            model: 'centralops-grounded-v2',
            createdAt: new Date().toISOString()
          };

          const updatedConv = await conversationService.appendMessages(
            conv.id,
            user.id,
            [userMsg, assistantMsg],
            {
              pendingAction,
              memoryContext: { ...immediateMemoryPatch, pendingClarification: null }
            }
          );

          await auditService.log({
            action: operatorPlan.modifyingPendingAction ? 'AI_ACTION_MODIFIED' : 'AI_ACTION_PROPOSED',
            performedBy: user.id,
            performedByName: user.name,
            targetResource: 'ai_assistant',
            targetId: pendingAction.confirmationId,
            details: {
              toolName: pendingAction.toolName,
              isMultiStep: pendingAction.isMultiStep,
              stepCount: pendingAction.steps?.length || 1
            }
          });

          return { conversation: updatedConv, message: assistantMsg };
        }

        // Immediate operator execution only (navigation, priority queue, reports, notifications, etc.)
        const combinedText = immediateOutputs.map((o) => o.message).join('\n\n');
        if (onChunk) onChunk(combinedText);
        const dedupedLinks = Array.from(new Map(links.map((l) => [l.path, l])).values());
        const assistantMsg = {
          id: uuidv4(),
          role: 'assistant',
          content: combinedText,
          ...(dedupedLinks.length > 0 ? { links: dedupedLinks } : {}),
          ...(clientEffects.length > 0 ? { clientEffect: clientEffects[0], clientEffects } : {}),
          ...(immediateOutputs.length === 1 ? { actionResult: immediateOutputs[0] } : {}),
          intent: clientEffects.length > 0 ? 'operator_navigation' : 'operator_query_executed',
          provider: 'local-engine',
          model: 'centralops-grounded-v2',
          createdAt: new Date().toISOString()
        };

        const updatedConv = await conversationService.appendMessages(
          conv.id,
          user.id,
          [userMsg, assistantMsg],
          { memoryContext: { ...immediateMemoryPatch, pendingClarification: null } }
        );
        return { conversation: updatedConv, message: assistantMsg };
      } catch (err) {
        if (err.isAuthorizationDenied || err.statusCode === 403) {
          const roleUpper = String(user.role || 'employee').toUpperCase();
          const denyText =
            `Your current role (**${roleUpper}**) does not have authorization to perform that operation. ` +
            `${err.message || ''}`.trim() +
            (user.role === 'employee'
              ? ` You can view and update your own assigned tasks in [/tasks](/tasks), check your meetings in [/meetings](/meetings), or acknowledge policies in [/compliance](/compliance).`
              : '');
          if (onChunk) onChunk(denyText);
          const assistantMsg = {
            id: uuidv4(),
            role: 'assistant',
            content: denyText,
            links:
              user.role === 'employee'
                ? [{ label: 'My Tasks', path: '/tasks' }, { label: 'My Meetings', path: '/meetings' }]
                : [{ label: 'Operations Dashboard', path: '/dashboard' }],
            intent: 'rbac_boundary',
            provider: 'local-engine',
            model: 'centralops-grounded-v2',
            createdAt: new Date().toISOString()
          };
          const updatedConv = await conversationService.appendMessages(
            conv.id,
            user.id,
            [userMsg, assistantMsg],
            { memoryContext: { pendingClarification: null } }
          );
          return { conversation: updatedConv, message: assistantMsg };
        }

        if (err.isClarificationNeeded) {
          const clarifyText = err.message;
          if (onChunk) onChunk(clarifyText);
          const nextClarification = err.toolName
            ? {
                toolName: err.toolName,
                missingFields: err.missingFields || [],
                draftArgs: err.draftArgs || {},
                remainingSteps: Array.isArray(err.remainingSteps) ? err.remainingSteps : [],
                originalPrompt: operatorPlan.fromClarification
                  ? `${activeClarification?.originalPrompt || ''} ${trimmed}`.trim()
                  : trimmed
              }
            : null;
          const assistantMsg = {
            id: uuidv4(),
            role: 'assistant',
            content: clarifyText,
            needsClarification: true,
            intent: 'clarification_needed',
            provider: 'local-engine',
            model: 'centralops-grounded-v2',
            createdAt: new Date().toISOString()
          };
          const updatedConv = await conversationService.appendMessages(
            conv.id,
            user.id,
            [userMsg, assistantMsg],
            { memoryContext: { pendingClarification: nextClarification } }
          );
          return { conversation: updatedConv, message: assistantMsg };
        }
        throw err;
      }
    }

    const overview = await aiService.getOperationalOverview(user, data);

    let finalText = '';
    const boundaryResult = detectSecurityOrCompensationBoundary(trimmed);
    let resolved = boundaryResult;
    let activeProvider = 'local-engine';
    let activeModel = 'centralops-grounded-v2';
    let providerWarning = null;
    const llmOutputs = [];
    const llmLinks = [];
    const llmEffects = [];

    const shouldBypassExternalLLM = Boolean(boundaryResult);

    if (!shouldBypassExternalLLM && (cfg.externalLLMConfigured || (cfg.misconfiguredReason && cfg.requestedProvider !== 'auto' && cfg.requestedProvider !== 'local-engine'))) {
      try {
        const scopedPromptPayload = {
          scope: data.scope,
          employeesCount: data.employees.length,
          departments: (data.departments || []).map((d) => ({
            id: d.id,
            name: d.name,
            departmentHead: d.departmentHead,
            employeeCount: d.employeeCount,
            activeProjects: d.activeProjects
          })),
          projects: (data.projects || []).map((p) => ({
            id: p.id,
            name: p.name,
            status: p.status,
            priority: p.priority,
            completionPercentage: p.completionPercentage,
            projectManager: p.projectManager,
            targetCompletionDate: p.targetCompletionDate,
            risks: p.risks
          })),
          employees: data.employees.map((e) => ({
            userId: e.userId,
            name: e.name,
            department: e.department,
            position: e.position,
            status: e.status,
            skills: e.skills
          })),
          tasksSummary: {
            total: data.tasks.length,
            active: data.tasks.filter(isTaskActive).length,
            overdue: data.tasks.filter((t) => isTaskOverdue(t)).length,
            completed: data.tasks.filter((t) => t.status === 'completed').length
          },
          tasks: data.tasks.slice(0, 80).map((t) => ({
            id: t.id,
            title: t.title,
            status: t.status,
            priority: t.priority,
            deadline: t.deadline,
            progress: t.progress,
            projectName: t.projectName,
            assignee: data.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned'
          })),
          meetings: data.meetings.map((m) => ({
            id: m.id,
            title: m.title,
            date: m.date,
            startTime: m.startTime,
            endTime: m.endTime,
            location: m.location,
            status: m.status,
            notes: m.notes,
            aiSummary: m.aiSummary
          })),
          alerts: data.alerts.filter((a) => a.status === 'active').slice(0, 20).map((a) => ({
            id: a.id,
            title: a.title,
            severity: a.severity,
            message: a.message
          })),
          overviewHealth: overview.health,
          workload: overview.workloadInsights,
          compliance: overview.complianceInsights
        };

        const historySlice = (conv.messages || []).slice(-16).map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: String(m.content || '')
        }));

        const sysPrompt =
          aiProvider.buildSystemPrompt(user, `${data.scope} scope`) +
          '\nConversational Memory & Working State:\n' +
          sanitizeForPrompt(conv.memoryContext || {}) +
          '\nWorkspace Data:\n' +
          sanitizeForPrompt(scopedPromptPayload);

        const llmMessages = [...historySlice, { role: 'user', content: trimmed }];
        const tools = aiToolService.selectRelevantTools(user, trimmed, {
          maxTools: 24,
          memoryContext: conv?.memoryContext
        });
        let streamedByLLM = false;
        const loopOnChunk = onChunk
          ? (delta) => {
              streamedByLLM = true;
              onChunk(delta);
            }
          : undefined;

        const maxToolSteps = cfg.maxToolSteps || MAX_LLM_TOOL_STEPS;
        let accumulatedMutatingCalls = [];
        let completenessRetries = 0;
        for (let iter = 0; iter < maxToolSteps; iter += 1) {
          if (signal?.aborted) {
            const abortErr = new Error('Request aborted by client.');
            abortErr.statusCode = 499;
            abortErr.code = 'ABORTED';
            throw abortErr;
          }

          const llmRes = await aiProvider.generate({
            systemPrompt: sysPrompt,
            messages: llmMessages,
            tools,
            onChunk: loopOnChunk,
            signal
          });

          if (!llmRes) {
            break;
          }

          activeProvider = llmRes.provider || activeProvider;
          activeModel = llmRes.model || activeModel;

          if (Array.isArray(llmRes.toolCalls) && llmRes.toolCalls.length > 0) {
            const normalizedCalls = llmRes.toolCalls.map((tc, idx) => {
              let parsedArgs = {};
              let argParseError = null;
              try {
                parsedArgs =
                  typeof tc.function?.arguments === 'string'
                    ? JSON.parse(tc.function.arguments || '{}')
                    : tc.function?.arguments || {};
                if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
                  argParseError = 'Tool arguments must be a JSON object.';
                  parsedArgs = {};
                }
              } catch (parseErr) {
                argParseError = `Invalid JSON tool arguments: ${parseErr.message}`;
                parsedArgs = {};
              }
              return {
                id: tc.id || `call_${iter}_${idx}`,
                type: tc.type || 'function',
                ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
                argParseError,
                function: {
                  name: tc.function?.name || '',
                  arguments:
                    typeof tc.function?.arguments === 'string'
                      ? tc.function.arguments
                      : JSON.stringify(parsedArgs)
                },
                planned: {
                  callId: tc.id || `call_${iter}_${idx}`,
                  toolName: tc.function?.name || '',
                  promptText: trimmed,
                  args: parsedArgs
                }
              };
            }).filter((item) => item.planned.toolName);

            if (normalizedCalls.length === 0) {
              if (llmRes.text) {
                finalText = llmRes.text;
              }
              break;
            }

            const malformedCall = normalizedCalls.find((item) => item.argParseError);
            if (malformedCall) {
              if (iter < maxToolSteps - 1) {
                llmMessages.push({
                  role: 'assistant',
                  content: llmRes.text || null,
                  tool_calls: normalizedCalls.map(({ id, type, thoughtSignature, function: fn }) => ({ id, type, ...(thoughtSignature ? { thoughtSignature } : {}), function: fn }))
                });
                normalizedCalls.forEach((callItem) => {
                  llmMessages.push({
                    role: 'tool',
                    tool_call_id: callItem.id,
                    content: JSON.stringify({
                      status: 'error',
                      toolName: callItem.planned.toolName,
                      message: callItem.argParseError || 'Skipped due to invalid sibling tool call JSON.'
                    })
                  });
                });
                continue;
              }
              const badArgsErr = new Error(malformedCall.argParseError);
              badArgsErr.statusCode = 400;
              throw badArgsErr;
            }

            const llmPlannedRaw = normalizedCalls.map((item) => item.planned);
            const mergedPlanned = deduplicatePlannedSteps([...accumulatedMutatingCalls, ...llmPlannedRaw]);
            const completeness = assessMultiActionCompleteness(trimmed, mergedPlanned, data);
            if (!completeness.complete && completenessRetries < 2 && iter < maxToolSteps - 1) {
              completenessRetries += 1;
              // Retain mutating proposals from this turn without executing them yet
              accumulatedMutatingCalls = deduplicatePlannedSteps([
                ...accumulatedMutatingCalls,
                ...llmPlannedRaw.filter((s) => aiToolService.registry.getTool(s.toolName)?.requiresConfirmation)
              ]);
              llmMessages.push({
                role: 'assistant',
                content: llmRes.text || null,
                tool_calls: normalizedCalls.map(({ id, type, thoughtSignature, function: fn }) => ({ id, type, ...(thoughtSignature ? { thoughtSignature } : {}), function: fn }))
              });
              normalizedCalls.forEach((callItem) => {
                llmMessages.push({
                  role: 'tool',
                  tool_call_id: callItem.id,
                  content: JSON.stringify({
                    status: 'incomplete_plan',
                    toolName: callItem.planned.toolName,
                    recordedArgs: callItem.planned.args,
                    missingRequirements: completeness.missingHints,
                    instruction: 'Your previous response did not include all actions requested by the user. Do NOT repeat actions already recorded above; emit ONLY the missing function calls now.'
                  })
                });
              });
              continue;
            }

            const llmPlanned = mergedPlanned;
            onProgress?.({
              phase: 'executing',
              label: `Executing ${llmPlanned.map((s) => s.toolName.replace(/_/g, ' ')).join(', ')}`,
              steps: llmPlanned.map((s) => ({
                toolName: s.toolName,
                label: s.toolName.replace(/_/g, ' '),
                status: 'running'
              }))
            });

            try {
              const { immediateSteps, pendingAction } = await aiToolService.prepareOperatorPlan(
                llmPlanned,
                user,
                conv.memoryContext,
                data
              );

              if (pendingAction) {
                const plannedCount = Array.isArray(pendingAction.steps) ? pendingAction.steps.length : 1;
                const missingList = completeness.complete ? [] : completeness.missingHints;
                pendingAction.executionCompleteness = {
                  requestedActions: plannedCount + missingList.length,
                  plannedActions: plannedCount,
                  approvedActions: 0,
                  executedActions: 0,
                  verifiedActions: 0,
                  failedOrOmittedActions: missingList,
                  isComplete: completeness.complete
                };
                if (!completeness.complete) {
                  pendingAction.warnings = [
                    ...(pendingAction.warnings || []),
                    `Plan completeness check: ${completeness.missingHints.join(' ')}`
                  ];
                  pendingAction.incompletePlanHints = completeness.missingHints;
                }
              }

              const stepOutputs = [];
              for (const step of immediateSteps) {
                if (signal?.aborted) {
                  const abortErr = new Error('Request aborted by client.');
                  abortErr.statusCode = 499;
                  abortErr.code = 'ABORTED';
                  throw abortErr;
                }
                const out = await aiToolService.executeImmediateStep(step, user, data);
                stepOutputs.push(out);
                llmOutputs.push(out);
                if (out.route) {
                  llmLinks.push({ label: step.actionLabel || 'Open Module', path: out.route });
                }
                if (out.clientEffect) {
                  llmEffects.push(out.clientEffect);
                }
              }

              if (pendingAction) {
                const confirmBody =
                  (llmOutputs.length ? `${llmOutputs.map((o) => o.message).join('\n\n')}\n\n---\n\n` : '') +
                  `### ${pendingAction.isMultiStep ? 'Multi-Step Action Plan Prepared' : 'Action Prepared'} — Confirmation Required\n` +
                  `${pendingAction.summary}\n\n- **Basis**: ${pendingAction.reasoning}\n` +
                  (pendingAction.riskLevel === 'destructive'
                    ? `- **Risk Level**: Destructive / irreversible operation — verify target record carefully\n`
                    : '') +
                  (pendingAction.isBulk && (pendingAction.affectedCount || 1) > 1
                    ? `- **Bulk Scope**: Affects ${pendingAction.affectedCount} records — review affected targets carefully\n`
                    : '') +
                  (pendingAction.warnings?.length ? `- **Warnings**: ${pendingAction.warnings.join('; ')}\n` : '') +
                  `\nClick **Confirm & Execute** below to commit ${pendingAction.isMultiStep ? 'these changes' : 'this change'} through CentralOps backend services.`;

                if (onChunk && !streamedByLLM) {
                  onChunk(confirmBody);
                }

                const dedupedLinks = Array.from(new Map(llmLinks.map((l) => [l.path, l])).values());
                const assistantMsg = {
                  id: uuidv4(),
                  role: 'assistant',
                  content: confirmBody,
                  pendingAction,
                  ...(dedupedLinks.length > 0 ? { links: dedupedLinks } : {}),
                  ...(llmEffects.length ? { clientEffect: llmEffects[0], clientEffects: llmEffects } : {}),
                  intent: pendingAction.isMultiStep ? 'operator_multistep_proposed' : 'operator_action_proposed',
                  provider: activeProvider,
                  model: activeModel,
                  createdAt: new Date().toISOString()
                };
                const llmMemoryPatch = extractMemoryPatchFromOutputs(llmOutputs);
                const updatedConv = await conversationService.appendMessages(
                  conv.id,
                  user.id,
                  [userMsg, assistantMsg],
                  { pendingAction, memoryContext: { ...llmMemoryPatch, pendingClarification: null } }
                );
                await auditService.log({
                  action: 'AI_ACTION_PROPOSED',
                  performedBy: user.id,
                  performedByName: user.name,
                  targetResource: 'ai_assistant',
                  targetId: pendingAction.confirmationId,
                  details: {
                    provider: activeProvider,
                    model: activeModel,
                    toolName: pendingAction.toolName,
                    isMultiStep: pendingAction.isMultiStep,
                    stepCount: pendingAction.steps?.length || 1
                  }
                });
                return { conversation: updatedConv, message: assistantMsg };
              }

              // All tool calls in this iteration were immediate read/navigation steps:
              // Feed structured backend outputs back to OpenAI for synthesis or follow-up steps.
              llmMessages.push({
                role: 'assistant',
                content: llmRes.text || null,
                tool_calls: normalizedCalls.map(({ id, type, thoughtSignature, function: fn }) => ({ id, type, ...(thoughtSignature ? { thoughtSignature } : {}), function: fn }))
              });
              normalizedCalls.forEach((callItem, idx) => {
                const matchedOutput = stepOutputs[idx] || { status: 'succeeded', message: 'Completed.' };
                llmMessages.push({
                  role: 'tool',
                  tool_call_id: callItem.id,
                  content: serializeToolOutputForLLM(matchedOutput, callItem.planned)
                });
              });
              continue;
            } catch (toolErr) {
              if (toolErr.isAuthorizationDenied || toolErr.statusCode === 403) {
                const roleUpper = String(user.role || 'employee').toUpperCase();
                const denyText =
                  `Your current role (**${roleUpper}**) does not have authorization to perform that operation. ` +
                  `${toolErr.message || ''}`.trim() +
                  (user.role === 'employee'
                    ? ` You can view and update your own assigned tasks in [/tasks](/tasks), check your meetings in [/meetings](/meetings), or acknowledge policies in [/compliance](/compliance).`
                    : '');
                if (onChunk && !streamedByLLM) onChunk(denyText);
                const assistantMsg = {
                  id: uuidv4(),
                  role: 'assistant',
                  content: denyText,
                  links:
                    user.role === 'employee'
                      ? [{ label: 'My Tasks', path: '/tasks' }, { label: 'My Meetings', path: '/meetings' }]
                      : [{ label: 'Operations Dashboard', path: '/dashboard' }],
                  intent: 'rbac_boundary',
                  provider: activeProvider,
                  model: activeModel,
                  createdAt: new Date().toISOString()
                };
                const updatedConv = await conversationService.appendMessages(
                  conv.id,
                  user.id,
                  [userMsg, assistantMsg],
                  { memoryContext: { pendingClarification: null } }
                );
                return { conversation: updatedConv, message: assistantMsg };
              }

              if (toolErr.isClarificationNeeded) {
                const clarifyText = toolErr.message;
                if (onChunk && !streamedByLLM) onChunk(clarifyText);
                const nextClarification = toolErr.toolName
                  ? {
                      toolName: toolErr.toolName,
                      missingFields: toolErr.missingFields || [],
                      draftArgs: toolErr.draftArgs || {},
                      remainingSteps: Array.isArray(toolErr.remainingSteps) ? toolErr.remainingSteps : [],
                      originalPrompt: trimmed
                    }
                  : null;
                const assistantMsg = {
                  id: uuidv4(),
                  role: 'assistant',
                  content: clarifyText,
                  needsClarification: true,
                  intent: 'clarification_needed',
                  provider: activeProvider,
                  model: activeModel,
                  createdAt: new Date().toISOString()
                };
                const updatedConv = await conversationService.appendMessages(
                  conv.id,
                  user.id,
                  [userMsg, assistantMsg],
                  { memoryContext: { pendingClarification: nextClarification } }
                );
                return { conversation: updatedConv, message: assistantMsg };
              }

              // Recoverable tool argument / execution error on non-RBAC failure: inform the LLM
              if (iter < maxToolSteps - 1) {
                llmMessages.push({
                  role: 'assistant',
                  content: llmRes.text || null,
                  tool_calls: normalizedCalls.map(({ id, type, thoughtSignature, function: fn }) => ({ id, type, ...(thoughtSignature ? { thoughtSignature } : {}), function: fn }))
                });
                normalizedCalls.forEach((callItem) => {
                  llmMessages.push({
                    role: 'tool',
                    tool_call_id: callItem.id,
                    content: JSON.stringify({
                      status: 'error',
                      toolName: callItem.planned.toolName,
                      message: sanitizeUntrustedText(toolErr.message || 'Tool execution failed.')
                    })
                  });
                });
                continue;
              }
              throw toolErr;
            }
          }

          if (llmRes.text) {
            finalText = llmRes.text;
          }
          break;
        }

        if (!finalText && llmOutputs.length > 0) {
          finalText = llmOutputs.map((o) => o.message).join('\n\n');
          if (onChunk && !streamedByLLM) {
            onChunk(finalText);
          }
        }
      } catch (err) {
        console.error('[AI Provider Failure]', {
          provider: cfg.activeProvider || cfg.requestedProvider,
          code: err?.code,
          statusCode: err?.statusCode,
          message: err?.message
        });

        // Never silently fall back or pretend an operation succeeded on quota exhaustion, rate limit, schema error, or invalid API key
        if (
          cfg.requestedProvider !== 'auto' ||
          process.env.AI_ALLOW_LOCAL_FALLBACK === 'false' ||
          err?.streamedPartial ||
          ['QUOTA_EXHAUSTED', 'RATE_LIMITED', 'INVALID_API_KEY', 'MODEL_NOT_FOUND', 'SCHEMA_VALIDATION_ERROR', 'BAD_REQUEST'].includes(err?.code)
        ) {
          throw err;
        }
        providerWarning = `External AI provider failed (${err?.code || 'ERROR'}: ${err?.message || 'unavailable'}); deterministic local-engine fallback active.`;
      }
    }

    if (!finalText) {
      if (!resolved) {
        resolved = await this.resolveGroundedAnswerLocally(trimmed, user, conv, overview, data);
      }
      finalText = resolved.answer;
      activeProvider = 'local-engine';
      activeModel = 'centralops-grounded-v2';
      if (onChunk) {
        const words = finalText.split(/(\s+)/);
        for (let i = 0; i < words.length; i += 6) {
          onChunk(words.slice(i, i + 6).join(''));
        }
      }
    }

    const useLocalAttachments = activeProvider === 'local-engine';
    const combinedLinks = [
      ...(useLocalAttachments && resolved?.links ? resolved.links : []),
      ...llmLinks
    ];
    const dedupedLinks = Array.from(new Map(combinedLinks.map((l) => [l.path, l])).values());
    const llmMemoryPatch = extractMemoryPatchFromOutputs(llmOutputs);
    const assistantMsg = {
      id: uuidv4(),
      role: 'assistant',
      content: finalText,
      citations: useLocalAttachments && resolved?.citations ? resolved.citations : [],
      links: dedupedLinks,
      ...(llmEffects.length > 0 ? { clientEffect: llmEffects[0], clientEffects: llmEffects } : {}),
      chart: useLocalAttachments ? resolved?.chart || null : null,
      suggestedFollowUps: resolved?.suggestedFollowUps || ['Show my pending tasks', 'Summarize active priorities'],
      intent:
        resolved?.intent ||
        (llmOutputs.length > 0 ? 'operator_query_executed' : 'ai_assistant_response'),
      provider: activeProvider,
      model: activeModel,
      isDeterministicFallback: activeProvider === 'local-engine' && cfg.externalLLMConfigured,
      providerDiagnostics: aiProvider.getDiagnostics(),
      ...(providerWarning ? { providerWarning } : {}),
      createdAt: new Date().toISOString()
    };

    const updatedConv = await conversationService.appendMessages(
      conv.id,
      user.id,
      [userMsg, assistantMsg],
      { memoryContext: { ...(resolved?.memoryPatch || {}), ...llmMemoryPatch, pendingClarification: null } }
    );

    return { conversation: updatedConv, message: assistantMsg };
  }

  async confirmPendingAction({ conversationId, confirmationId, overrides = {}, decision = 'confirm' }, user) {
    await systemConfigService.assertAIEnabled();

    if (!conversationId || !confirmationId) {
      const error = new Error('conversationId and confirmationId are required.');
      error.statusCode = 400;
      throw error;
    }

    return conversationService.withConfirmationLock(conversationId, async () => {
      const conv = await conversationService.getConversation(conversationId, user.id);
      const pending = conv.pendingAction;

      if (!pending || String(pending.confirmationId) !== String(confirmationId) || pending.status !== 'pending') {
        const error = new Error('No matching pending AI action found.');
        error.statusCode = 404;
        throw error;
      }

      if (decision === 'cancel') {
        const cancelledAction = { ...pending, status: 'cancelled' };
        const msg = {
          id: uuidv4(),
          role: 'assistant',
          content: `Action **${pending.actionLabel}** was cancelled; no database changes were made.`,
          createdAt: new Date().toISOString()
        };
        const updatedConv = await conversationService.appendMessages(conv.id, user.id, [msg], {
          pendingAction: cancelledAction
        });
        return { cancelled: true, conversation: updatedConv, message: msg };
      }

      let executionResult;
      try {
        executionResult = await aiToolService.executeConfirmedAction(pending, user, overrides);
      } catch (err) {
        if (err.statusCode === 400 && /expired/i.test(err.message)) {
          await conversationService.setPendingAction(conv.id, user.id, { ...pending, status: 'expired' });
        }
        throw err;
      }

      const executedAction = {
        ...pending,
        status: executionResult.partialFailure ? 'partially_completed' : 'executed',
        result: executionResult
      };

      const stepList = Array.isArray(executionResult.stepResults)
        ? executionResult.stepResults.filter((s) => s.status === 'succeeded')
        : [executionResult];
      const memoryPatch = { pendingClarification: null };
      const taskIds = stepList.filter((s) => s.recordType === 'task' && s.recordId).map((s) => String(s.recordId));
      const meetingIds = stepList.filter((s) => s.recordType === 'meeting' && s.recordId).map((s) => String(s.recordId));
      const empIds = [
        ...stepList
          .filter((s) => s.recordType === 'employee' && (s.record?.userId || s.recordId))
          .map((s) => String(s.record?.userId || s.recordId)),
        ...stepList
          .filter((s) => s.recordType === 'task' && s.record?.assignedTo)
          .map((s) => String(s.record.assignedTo))
      ];
      const teamIds = stepList.filter((s) => s.recordType === 'team' && s.recordId).map((s) => String(s.recordId));
      const incidentIds = stepList
        .filter((s) => (s.recordType === 'incident' || s.recordType === 'alert') && s.recordId)
        .map((s) => String(s.recordId));
      const automationRuleIds = stepList
        .filter((s) => s.recordType === 'automation_rule' && s.recordId)
        .map((s) => String(s.recordId));
      if (taskIds.length) memoryPatch.lastTaskIds = taskIds;
      if (meetingIds.length) memoryPatch.lastMeetingIds = meetingIds;
      if (empIds.length) memoryPatch.lastEmployeeIds = empIds;
      if (teamIds.length) memoryPatch.lastTeamIds = teamIds;
      if (incidentIds.length) memoryPatch.lastAlertIds = incidentIds;
      if (automationRuleIds.length) memoryPatch.lastAutomationRuleIds = automationRuleIds;

      const labelByRoute = {
        '/meetings': 'Open Meetings',
        '/tasks': 'Open Tasks',
        '/alerts': 'Open Alerts',
        '/employees': 'Open Employees',
        '/teams': 'Open Teams',
        '/compliance': 'Open Compliance',
        '/interviews': 'Open Interviews',
        '/priority-queue': 'Open Priority Queue',
        '/analytics': 'Open Analytics',
        '/profile': 'Open Profile',
        '/audit-logs': 'Open Audit Logs',
        '/dashboard': 'Open Dashboard'
      };
      const resultLinks =
        Array.isArray(executionResult.routes) && executionResult.routes.length > 0
          ? executionResult.routes
          : executionResult.route
            ? [{ label: labelByRoute[executionResult.route] || 'Open Module', path: executionResult.route }]
            : [];

      const plannedStepsList = Array.isArray(pending.steps) ? pending.steps : [pending];
      const allStepResults = Array.isArray(executionResult.stepResults)
        ? executionResult.stepResults
        : [{ status: 'succeeded', recordId: executionResult.recordId, toolName: pending.toolName }];
      const succeededSteps = allStepResults.filter((s) => s.status === 'succeeded');
      const failedSteps = allStepResults.filter((s) => s.status !== 'succeeded');
      const omittedHints = Array.isArray(pending.incompletePlanHints) ? pending.incompletePlanHints : [];
      const executionCompleteness = {
        requestedActions: pending.executionCompleteness?.requestedActions ?? (plannedStepsList.length + omittedHints.length),
        plannedActions: plannedStepsList.length,
        approvedActions: plannedStepsList.length,
        executedActions: succeededSteps.length,
        verifiedActions: succeededSteps.filter((s) => s.verified === true).length,
        failedOrOmittedActions: [
          ...failedSteps.map((s) => `${s.toolName}: ${s.error || 'failed'}`),
          ...omittedHints
        ],
        isComplete: failedSteps.length === 0 && omittedHints.length === 0 && !executionResult.partialFailure
      };

      const heading =
        executionResult.partialFailure || omittedHints.length > 0
          ? '### Workflow Partially Completed'
          : '### Action Executed';

      const assistantMsg = {
        id: uuidv4(),
        role: 'assistant',
        content:
          `${heading}\n${executionResult.message}` +
          (omittedHints.length ? `\n\n**Omitted/Incomplete Actions:** ${omittedHints.join(' ')}` : '') +
          (executionResult.warnings?.length ? `\n\n**Notes:** ${executionResult.warnings.join(' ')}` : ''),
        links: resultLinks,
        actionResult: executionResult,
        executionCompleteness,
        createdAt: new Date().toISOString()
      };

      const updatedConv = await conversationService.appendMessages(conv.id, user.id, [assistantMsg], {
        pendingAction: executedAction,
        memoryContext: memoryPatch
      });

      return { executed: true, result: executionResult, conversation: updatedConv, message: assistantMsg };
    });
  }
}

module.exports = new ChatOrchestrator();
