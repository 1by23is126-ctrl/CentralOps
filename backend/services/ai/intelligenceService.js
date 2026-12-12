const scopedContextService = require('./scopedContextService');
const taskService = require('../taskService');
const { incidentService } = require('../incidentService');
const { aiProvider, sanitizeForPrompt } = require('./aiProvider');

function computeMonthWindows(asOfInput = null) {
  const ref = asOfInput ? new Date(asOfInput) : new Date();
  const safeRef = Number.isNaN(ref.getTime()) ? new Date() : ref;
  const year = safeRef.getUTCFullYear();
  const month = safeRef.getUTCMonth();

  const currStart = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
  const currEnd = new Date(Date.UTC(year, month + 1, 0, 23, 59, 59, 999));

  const prevStart = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
  const prevEnd = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));

  const fmtLabel = (d) => d.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const fmtYMD = (d) => d.toISOString().split('T')[0];

  const daysInMonth = currEnd.getUTCDate();
  const daysElapsed = safeRef.getUTCDate();
  const isPartialMonth = daysElapsed < daysInMonth;
  const effectiveCurrEnd = isPartialMonth ? safeRef : currEnd;
  const currLabel = fmtLabel(currStart);
  const prevLabel = fmtLabel(prevStart);

  return {
    isPartialMonth,
    comparisonBasis: isPartialMonth ? 'partial_month_to_date_vs_full_month' : 'full_calendar_months',
    partialMonthNotice: isPartialMonth
      ? `Partial-month comparison: ${currLabel} includes month-to-date activity through ${fmtYMD(effectiveCurrEnd)} (${daysElapsed} of ${daysInMonth} days) compared against the full month of ${prevLabel} (${prevEnd.getUTCDate()} days).`
      : `Full-month comparison covering complete calendar months (${currLabel} vs ${prevLabel}).`,
    currentMonth: {
      key: `${currStart.getUTCFullYear()}-${String(currStart.getUTCMonth() + 1).padStart(2, '0')}`,
      label: isPartialMonth ? `${currLabel} (MTD: ${daysElapsed}/${daysInMonth}d)` : currLabel,
      monthLabel: currLabel,
      start: fmtYMD(currStart),
      end: fmtYMD(effectiveCurrEnd),
      calendarMonthEnd: fmtYMD(currEnd),
      isPartial: isPartialMonth,
      daysElapsed,
      daysInMonth,
      startMs: currStart.getTime(),
      endMs: effectiveCurrEnd.getTime()
    },
    previousMonth: {
      key: `${prevStart.getUTCFullYear()}-${String(prevStart.getUTCMonth() + 1).padStart(2, '0')}`,
      label: prevLabel,
      monthLabel: prevLabel,
      start: fmtYMD(prevStart),
      end: fmtYMD(prevEnd),
      isPartial: false,
      daysInMonth: prevEnd.getUTCDate(),
      startMs: prevStart.getTime(),
      endMs: prevEnd.getTime()
    }
  };
}

function inMonthWindow(isoOrDate, win) {
  if (!isoOrDate) return false;
  const ms = new Date(isoOrDate).getTime();
  if (Number.isNaN(ms)) return false;
  return ms >= win.startMs && ms <= win.endMs;
}

function buildDeltaMetric(label, current, previous, unit = '') {
  const delta = Number((current - previous).toFixed(1));
  const percentChange =
    previous > 0 ? Number((((current - previous) / previous) * 100).toFixed(1)) : null;
  return {
    label,
    current,
    previous,
    delta,
    percentChange,
    unit,
    trend: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'
  };
}

const MODULE_CATALOG = [
  { label: 'Operations Dashboard', path: '/dashboard', keywords: 'dashboard overview home kpi', roles: ['admin', 'manager', 'employee'] },
  { label: 'CentralOps AI Assistant', path: '/ai-assistant', keywords: 'ai assistant chatbot copilot insights', roles: ['admin', 'manager', 'employee'] },
  { label: 'AI Priority Queue', path: '/priority-queue', keywords: 'priority queue urgent deadlines bottlenecks dependencies', roles: ['admin', 'manager', 'employee'] },
  { label: 'Analytics & BI', path: '/analytics', keywords: 'analytics business intelligence reports productivity trends', roles: ['admin', 'manager', 'employee'] },
  { label: 'Tasks Management', path: '/tasks', keywords: 'tasks subtasks assign deadline', roles: ['admin', 'manager', 'employee'] },
  { label: 'Meetings Schedule', path: '/meetings', keywords: 'meetings calendar google sync agenda', roles: ['admin', 'manager', 'employee'] },
  { label: 'Teams & Capacity', path: '/teams', keywords: 'teams members capacity', roles: ['admin', 'manager', 'employee'] },
  { label: 'Employees Directory', path: '/employees', keywords: 'employees staff directory skills', roles: ['admin', 'manager'] },
  { label: 'Interview Pipeline', path: '/interviews', keywords: 'interviews candidates hiring', roles: ['admin', 'manager'] },
  { label: 'Compliance & Policies', path: '/compliance', keywords: 'compliance policies audit', roles: ['admin', 'manager', 'employee'] },
  { label: 'Alerts & Predictive Radar', path: '/alerts', keywords: 'alerts notifications warnings predictive', roles: ['admin', 'manager', 'employee'] },
  { label: 'Audit Logs', path: '/audit-logs', keywords: 'audit logs security trail', roles: ['admin'] }
];

function resolveDependencyTask(depId, taskById) {
  const raw = String(depId || '').trim();
  if (!raw) return null;
  if (taskById.has(raw)) return taskById.get(raw);
  const taskMatch = raw.match(/^TASK-0*(\d+)$/i);
  if (taskMatch && taskById.has(taskMatch[1])) {
    return taskById.get(taskMatch[1]);
  }
  return null;
}

class IntelligenceService {
  async getPriorityQueue(user, preloadedData = null) {
    const data = preloadedData || (await scopedContextService.loadScopedWorkspaceData(user));
    const now = Date.now();
    const taskById = new Map(data.tasks.map((t) => [String(t.id), t]));
    const activeTasks = data.tasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');

    const queue = activeTasks.map((task) => {
      const risk = taskService.evaluateTaskDelayRisk(task);
      const deadlineMs = task.deadline ? new Date(task.deadline).getTime() : NaN;
      const hoursLeft = Number.isNaN(deadlineMs) ? 9999 : (deadlineMs - now) / (1000 * 60 * 60);
      const progress = Number(task.progress || 0);

      const blockedBy = (task.dependencies || [])
        .map((depId) => resolveDependencyTask(depId, taskById))
        .filter((dep) => dep && dep.status !== 'completed')
        .map((dep) => ({ id: dep.id, title: dep.title, status: dep.status }));

      let score = 0;
      const reasons = [];

      if (task.priority === 'critical') {
        score += 36;
        reasons.push('Marked critical priority (+36)');
      } else if (task.priority === 'high') {
        score += 30;
        reasons.push('Marked high priority (+30)');
      } else if (task.priority === 'medium') {
        score += 18;
        reasons.push('Marked medium priority (+18)');
      } else {
        score += 8;
        reasons.push('Marked low priority (+8)');
      }

      if (hoursLeft < 0 || task.status === 'overdue') {
        score += 40;
        const overdueDays = hoursLeft < 0 ? Math.max(1, Math.ceil(Math.abs(hoursLeft) / 24)) : 1;
        reasons.push(`Overdue by ${overdueDays} day(s) (+40)`);
      } else if (hoursLeft <= 48) {
        score += 30;
        reasons.push('Due within 48 hours (+30)');
      } else if (hoursLeft <= 120) {
        score += 18;
        reasons.push('Due within 5 days (+18)');
      } else if (hoursLeft <= 336) {
        score += 8;
        reasons.push('Due within 14 days (+8)');
      }

      if (blockedBy.length > 0) {
        const depBoost = Math.min(25, blockedBy.length * 15);
        score += depBoost;
        reasons.push(`Blocked by ${blockedBy.length} unfinished dependency task(s) (+${depBoost})`);
      }

      if (hoursLeft <= 72 && progress < 50) {
        score += 10;
        reasons.push(`Low progress (${progress}%) near deadline (+10)`);
      }

      if (task.status === 'pending' && hoursLeft <= 72) {
        score += 5;
        reasons.push('Still pending start (+5)');
      }

      const priorityScore = Math.min(100, score);
      let recommendedPriority = 'low';
      let urgencyLabel = 'normal';
      if (priorityScore >= 70) {
        recommendedPriority = 'high';
        urgencyLabel = 'critical';
      } else if (priorityScore >= 45) {
        recommendedPriority = 'high';
        urgencyLabel = 'urgent';
      } else if (priorityScore >= 25) {
        recommendedPriority = 'medium';
        urgencyLabel = 'elevated';
      }

      const assigneeName = data.employeeNameByUserId.get(String(task.assignedTo)) || 'Unassigned';

      return {
        id: task.id,
        title: task.title,
        description: task.description,
        projectName: task.projectName || 'General Operations',
        status: task.status,
        currentPriority: task.priority,
        recommendedPriority,
        priorityMismatch: recommendedPriority !== task.priority,
        priorityScore,
        urgencyLabel,
        deadline: task.deadline,
        daysUntilDeadline: risk.daysUntilDeadline,
        progress,
        estimatedHours: task.estimatedHours || null,
        assignedTo: task.assignedTo,
        assigneeName,
        delayRisk: risk.delayRisk,
        blockedBy,
        reasons
      };
    });

    queue.sort((a, b) => b.priorityScore - a.priorityScore);

    return {
      scope: data.scope,
      generatedAt: new Date().toISOString(),
      summary: {
        totalActive: queue.length,
        criticalCount: queue.filter((q) => q.urgencyLabel === 'critical').length,
        urgentCount: queue.filter((q) => q.urgencyLabel === 'urgent').length,
        blockedCount: queue.filter((q) => q.blockedBy.length > 0).length,
        reprioritizeSuggested: queue.filter((q) => q.priorityMismatch).length
      },
      queue
    };
  }

  async recommendTaskAssignment({ title = '', description = '', department = '', requiredSkills = [] }, user) {
    if (user.role === 'employee') {
      const error = new Error('Only managers and administrators can request AI assignment recommendations');
      error.statusCode = 403;
      throw error;
    }

    const data = await scopedContextService.loadScopedWorkspaceData(user);
    const activeTasks = data.tasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');
    const queryText = `${title} ${description} ${department} ${(requiredSkills || []).join(' ')}`.toLowerCase();
    const keywords = queryText.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);

    const candidates = data.employees.map((emp) => {
      const empTasks = activeTasks.filter((t) => String(t.assignedTo) === String(emp.userId));
      const estimatedHours = empTasks.reduce((sum, t) => sum + (Number(t.estimatedHours) || 0), 0);
      const activeCount = empTasks.length;

      let loadStatus = 'balanced';
      if (activeCount >= 8 || estimatedHours >= 45) loadStatus = 'overloaded';
      else if (activeCount >= 5 || estimatedHours >= 30) loadStatus = 'high';
      else if (activeCount <= 1 && estimatedHours <= 8) loadStatus = 'available';

      const skills = Array.isArray(emp.skills) ? emp.skills : [];
      const profileText = `${emp.department || ''} ${emp.position || ''} ${skills.join(' ')}`.toLowerCase();
      const matchedKeywords = [...new Set(keywords.filter((kw) => profileText.includes(kw)))];

      let score = 50;
      const reasons = [];
      if (loadStatus === 'available') {
        score += 28;
        reasons.push(`Low current load (${activeCount} active task(s), ${estimatedHours}h)`);
      } else if (loadStatus === 'balanced') {
        score += 18;
        reasons.push(`Balanced workload (${activeCount} active task(s))`);
      } else if (loadStatus === 'high') {
        score -= 10;
        reasons.push(`High workload (${activeCount} active task(s), ${estimatedHours}h)`);
      } else {
        score -= 30;
        reasons.push(`Overloaded (${activeCount} active task(s), ${estimatedHours}h) — avoid adding work`);
      }

      if (department && emp.department && emp.department.toLowerCase() === department.toLowerCase()) {
        score += 15;
        reasons.push(`Department match (${emp.department})`);
      }
      if (matchedKeywords.length > 0) {
        const bonus = Math.min(25, matchedKeywords.length * 8);
        score += bonus;
        reasons.push(`Skill/role match: ${matchedKeywords.slice(0, 4).join(', ')}`);
      }
      if (emp.performance?.rating) {
        score += Math.min(10, Number(emp.performance.rating) * 2);
      }

      return {
        userId: emp.userId,
        employeeId: emp.id,
        name: emp.name,
        department: emp.department,
        position: emp.position,
        skills,
        activeTasks: activeCount,
        estimatedHours,
        loadStatus,
        suitabilityScore: Math.max(0, Math.min(100, score)),
        reasons
      };
    });

    candidates.sort((a, b) => b.suitabilityScore - a.suitabilityScore);

    const overloaded = candidates.filter((c) => c.loadStatus === 'overloaded' || c.loadStatus === 'high');
    const available = candidates.filter((c) => c.loadStatus === 'available' || c.loadStatus === 'balanced');
    const redistributionSuggestions = [];
    for (const heavy of overloaded) {
      const target = available.find((a) => String(a.userId) !== String(heavy.userId));
      if (target) {
        redistributionSuggestions.push({
          fromUserId: heavy.userId,
          fromName: heavy.name,
          fromActiveTasks: heavy.activeTasks,
          toUserId: target.userId,
          toName: target.name,
          toActiveTasks: target.activeTasks,
          suggestion: `Consider reassigning non-critical tasks from ${heavy.name} (${heavy.activeTasks} active) to ${target.name} (${target.activeTasks} active).`
        });
      }
    }

    return {
      scope: data.scope,
      recommendedAssignee: candidates[0] || null,
      candidates,
      overloadedEmployees: overloaded,
      redistributionSuggestions
    };
  }

  async breakdownTask({ title, description = '', deadline = '', estimatedHours = 16, priority = 'medium' }, user) {
    if (user.role === 'employee') {
      const error = new Error('Only managers and administrators can break down team tasks');
      error.statusCode = 403;
      throw error;
    }

    const totalHours = Math.max(4, Number(estimatedHours) || 16);
    const targetDeadline = deadline ? new Date(deadline) : new Date(Date.now() + 7 * 86400000);
    const now = Date.now();
    const spanMs = Math.max(2 * 86400000, targetDeadline.getTime() - now);
    const data = await scopedContextService.loadScopedWorkspaceData(user);

    const providerCfg = aiProvider.getConfig();
    if (providerCfg.externalLLMConfigured) {
      try {
        const prompt = [
          'Break down the following enterprise task into 4-5 actionable subtasks.',
          'Return ONLY valid JSON with key "subtasks": array of { "title", "description", "estimatedHours", "suggestedRole", "dayFraction" (0.2 to 1.0), "dependsOnPrevious": boolean }.',
          sanitizeForPrompt({ title, description, priority, estimatedHours: totalHours, targetDeadline: targetDeadline.toISOString() })
        ].join('\n');

        const result = await aiProvider.generate({
          systemPrompt: 'You are an enterprise technical project planner. Output strict JSON only.',
          messages: [{ role: 'user', content: prompt }]
        });

        if (result?.text) {
          const jsonMatch = result.text.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            if (Array.isArray(parsed.subtasks) && parsed.subtasks.length > 0) {
              const subtasks = parsed.subtasks.slice(0, 6).map((st, idx) => ({
                step: idx + 1,
                title: String(st.title || `Subtask ${idx + 1}`).slice(0, 120),
                description: String(st.description || title),
                estimatedHours: Math.max(1, Number(st.estimatedHours) || Math.round(totalHours / parsed.subtasks.length)),
                suggestedRole: String(st.suggestedRole || 'Operations Specialist'),
                suggestedDeadline: new Date(now + spanMs * Math.min(1, Math.max(0.2, Number(st.dayFraction) || (idx + 1) / parsed.subtasks.length))).toISOString().split('T')[0],
                dependsOnStep: st.dependsOnPrevious && idx > 0 ? idx : null
              }));
              return {
                parentTitle: title,
                source: `${result.provider}:${result.model}`,
                subtasks,
                availableEmployees: data.employees.map((e) => ({ userId: e.userId, name: e.name, department: e.department, position: e.position })),
                note: 'Subtasks and effort estimates are AI-proposed and require confirmation before creation.'
              };
            }
          }
        }
      } catch {
        // Fall back cleanly to structured decomposition below
      }
    }

    const phases = [
      {
        title: `Scope & Requirements Audit: ${title}`,
        description: `Clarify acceptance criteria, dependencies, and stakeholders for "${title}". ${description ? `Context: ${description}` : ''}`.trim(),
        fraction: 0.2,
        hoursRatio: 0.2,
        role: 'Lead / Operations Coordinator',
        dependsOnStep: null
      },
      {
        title: `Core Execution Phase: ${title}`,
        description: `Implement primary deliverables and operational updates required for "${title}".`,
        fraction: 0.55,
        hoursRatio: 0.4,
        role: 'Primary Specialist / Engineer',
        dependsOnStep: 1
      },
      {
        title: `Verification & Cross-Team Review: ${title}`,
        description: `Validate outcomes against SLA/compliance criteria and resolve blockers for "${title}".`,
        fraction: 0.8,
        hoursRatio: 0.25,
        role: 'QA / Peer Reviewer',
        dependsOnStep: 2
      },
      {
        title: `Final Sign-Off & Handoff: ${title}`,
        description: `Document completion, update CentralOps status, and brief stakeholders on "${title}".`,
        fraction: 1.0,
        hoursRatio: 0.15,
        role: 'Manager / Owner',
        dependsOnStep: 3
      }
    ];

    const subtasks = phases.map((p, idx) => ({
      step: idx + 1,
      title: p.title,
      description: p.description,
      estimatedHours: Math.max(1, Math.round(totalHours * p.hoursRatio)),
      suggestedRole: p.role,
      suggestedDeadline: new Date(now + spanMs * p.fraction).toISOString().split('T')[0],
      dependsOnStep: p.dependsOnStep
    }));

    return {
      parentTitle: title,
      source: 'centralops-structured-planner',
      subtasks,
      availableEmployees: data.employees.map((e) => ({ userId: e.userId, name: e.name, department: e.department, position: e.position })),
      note: 'Effort hours and target dates are suggested planning estimates derived from your task deadline and scope; review and confirm before creating.'
    };
  }

  async getBusinessIntelligence(user, filters = {}, preloadedData = null) {
    const data = preloadedData || (await scopedContextService.loadScopedWorkspaceData(user));
    const now = Date.now();

    const scopedEmployees = filters.department
      ? data.employees.filter((e) => String(e.department).toLowerCase() === String(filters.department).toLowerCase())
      : data.employees;
    const empUserIds = new Set(scopedEmployees.map((e) => String(e.userId)));

    const scopedTasks = filters.department
      ? data.tasks.filter((t) => empUserIds.has(String(t.assignedTo)))
      : data.tasks;

    const totalTasks = scopedTasks.length;
    const completedTasks = scopedTasks.filter((t) => t.status === 'completed');
    const inProgressTasks = scopedTasks.filter((t) => t.status === 'in-progress');
    const pendingTasks = scopedTasks.filter((t) => t.status === 'pending');
    const cancelledTasks = scopedTasks.filter((t) => t.status === 'cancelled');
    const activeTasks = scopedTasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');

    const overdueTasks = activeTasks.filter(
      (t) => t.status === 'overdue' || (t.deadline && new Date(t.deadline).getTime() < now)
    );
    const completionRate = totalTasks > 0 ? Math.round((completedTasks.length / totalTasks) * 100) : 0;

    // Department performance (real counts only)
    const deptMap = {};
    for (const emp of scopedEmployees) {
      const dept = emp.department || 'General';
      if (!deptMap[dept]) {
        deptMap[dept] = { department: dept, headcount: 0, totalTasks: 0, completedTasks: 0, overdueTasks: 0, activeTasks: 0 };
      }
      deptMap[dept].headcount += 1;
    }
    const empDeptByUserId = new Map(scopedEmployees.map((e) => [String(e.userId), e.department || 'General']));
    for (const task of scopedTasks) {
      const dept = empDeptByUserId.get(String(task.assignedTo)) || 'Unassigned';
      if (!deptMap[dept]) {
        deptMap[dept] = { department: dept, headcount: 0, totalTasks: 0, completedTasks: 0, overdueTasks: 0, activeTasks: 0 };
      }
      deptMap[dept].totalTasks += 1;
      if (task.status === 'completed') deptMap[dept].completedTasks += 1;
      else if (task.status !== 'cancelled') {
        deptMap[dept].activeTasks += 1;
        if (task.status === 'overdue' || (task.deadline && new Date(task.deadline).getTime() < now)) {
          deptMap[dept].overdueTasks += 1;
        }
      }
    }
    const departmentPerformance = Object.values(deptMap).map((d) => ({
      ...d,
      completionRate: d.totalTasks > 0 ? Math.round((d.completedTasks / d.totalTasks) * 100) : 0
    }));

    // Employee productivity & workload (real counts)
    const employeeProductivity = scopedEmployees.map((emp) => {
      const eTasks = scopedTasks.filter((t) => String(t.assignedTo) === String(emp.userId));
      const eCompleted = eTasks.filter((t) => t.status === 'completed').length;
      const eActive = eTasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');
      const eOverdue = eActive.filter(
        (t) => t.status === 'overdue' || (t.deadline && new Date(t.deadline).getTime() < now)
      ).length;
      const estimatedHours = eActive.reduce((s, t) => s + (Number(t.estimatedHours) || 0), 0);
      return {
        userId: emp.userId,
        name: emp.name,
        department: emp.department,
        position: emp.position,
        totalTasks: eTasks.length,
        completedTasks: eCompleted,
        activeTasks: eActive.length,
        overdueTasks: eOverdue,
        estimatedHours,
        completionRate: eTasks.length > 0 ? Math.round((eCompleted / eTasks.length) * 100) : 0,
        rating: emp.performance?.rating ?? null
      };
    });
    employeeProductivity.sort((a, b) => b.completedTasks - a.completedTasks || a.overdueTasks - b.overdueTasks);

    // Project progress analysis (merged with projects collection records)
    const projectMetaByName = new Map((data.projects || []).map((p) => [String(p.name).toLowerCase(), p]));
    const projMap = {};
    for (const p of data.projects || []) {
      if (!filters.department || scopedTasks.some((t) => t.projectName === p.name)) {
        projMap[p.name] = {
          projectName: p.name,
          total: 0,
          completed: 0,
          active: 0,
          overdue: 0,
          blocked: 0,
          atRisk: 0,
          progressSum: 0
        };
      }
    }
    for (const task of scopedTasks) {
      const pName = task.projectName || 'General Operations';
      if (!projMap[pName]) {
        projMap[pName] = { projectName: pName, total: 0, completed: 0, active: 0, overdue: 0, blocked: 0, atRisk: 0, progressSum: 0 };
      }
      const bucket = projMap[pName];
      bucket.total += 1;
      bucket.progressSum += task.status === 'completed' ? 100 : Number(task.progress || 0);
      if (task.status === 'completed') bucket.completed += 1;
      else if (task.status !== 'cancelled') {
        bucket.active += 1;
        const risk = taskService.evaluateTaskDelayRisk(task);
        if (task.status === 'overdue' || (task.deadline && new Date(task.deadline).getTime() < now)) bucket.overdue += 1;
        if (task.status === 'blocked') bucket.blocked += 1;
        if (risk.delayRisk === 'high' || risk.delayRisk === 'critical') bucket.atRisk += 1;
      }
    }
    const projectProgress = Object.values(projMap).map((p) => {
      const meta = projectMetaByName.get(String(p.projectName).toLowerCase());
      const targetMs = meta?.targetCompletionDate ? new Date(meta.targetCompletionDate).getTime() : NaN;
      const daysToDeadline = Number.isNaN(targetMs) ? null : Math.ceil((targetMs - now) / 86400000);
      const isCompleted = meta?.status === 'Completed' || (p.total > 0 && p.completed === p.total);
      const hasDeadlinePressure = !isCompleted && daysToDeadline !== null && daysToDeadline <= 21;
      const isAtRisk = !isCompleted && (p.overdue > 0 || p.atRisk > 0 || p.blocked > 0 || (daysToDeadline !== null && daysToDeadline < 0));
      return {
        id: meta?.id || null,
        projectName: p.projectName,
        status: meta?.status || (isCompleted ? 'Completed' : 'In Progress'),
        priority: meta?.priority || 'Medium',
        projectManager: meta?.projectManager || null,
        targetCompletionDate: meta?.targetCompletionDate || null,
        daysToDeadline,
        completionPercentage: meta?.completionPercentage ?? (p.total > 0 ? Math.round(p.progressSum / p.total) : 0),
        milestones: meta?.milestones || [],
        risks: meta?.risks || [],
        total: p.total,
        completed: p.completed,
        active: p.active,
        overdue: p.overdue,
        blocked: p.blocked,
        atRisk: p.atRisk,
        avgProgress: p.total > 0 ? Math.round(p.progressSum / p.total) : (meta?.completionPercentage ?? 0),
        health: isCompleted ? 'completed' : isAtRisk ? 'at-risk' : hasDeadlinePressure ? 'attention' : 'on-track'
      };
    });

    // Task timeline trend grouped by actual task month (createdAt/deadline)
    const monthBuckets = new Map();
    for (const t of scopedTasks) {
      const dt = new Date(t.updatedAt || t.createdAt || Date.now());
      const key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
      const label = dt.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
      if (!monthBuckets.has(key)) {
        monthBuckets.set(key, { key, period: label, created: 0, completed: 0, active: 0 });
      }
      const b = monthBuckets.get(key);
      b.created += 1;
      if (t.status === 'completed') b.completed += 1;
      else if (t.status !== 'cancelled') b.active += 1;
    }
    const completionTrends = Array.from(monthBuckets.values()).sort((a, b) => a.key.localeCompare(b.key));

    // Compliance real rate (strictly scoped to authorized employees; safe zero-denominator handling)
    const complianceRate =
      user.role === 'employee'
        ? (() => {
            const req = data.compliance.filter((p) => p.requiresAcknowledgment);
            if (!req.length) return 100;
            const ack = req.filter((p) => (p.acknowledgedBy || []).map(String).includes(String(user.id))).length;
            return Math.round((ack / req.length) * 100);
          })()
        : data.compliance.length === 0
          ? 100
          : scopedEmployees.length === 0
            ? 0
            : Math.round(
                (data.compliance.reduce((s, p) => {
                  const acked = (p.acknowledgedBy || []).filter((id) =>
                    user.role === 'admin' ? true : empUserIds.has(String(id))
                  );
                  return s + Math.min(scopedEmployees.length, acked.length);
                }, 0) /
                  (data.compliance.length * scopedEmployees.length)) *
                  100
              );

    // Bottlenecks
    const bottlenecks = [];
    const overloadedStaff = employeeProductivity.filter((e) => e.activeTasks >= 8 || e.estimatedHours >= 45);
    if (overloadedStaff.length > 0) {
      bottlenecks.push({
        type: 'workload',
        severity: 'high',
        title: `${overloadedStaff.length} overloaded team member(s)`,
        detail: overloadedStaff.map((s) => `${s.name} (${s.activeTasks} active, ${s.estimatedHours}h)`).join(', ')
      });
    }
    if (overdueTasks.length > 0) {
      bottlenecks.push({
        type: 'deadline',
        severity: 'high',
        title: `${overdueTasks.length} overdue active task(s)`,
        detail: overdueTasks.slice(0, 3).map((t) => t.title).join(', ')
      });
    }
    const blockedTasks = activeTasks.filter((t) => Array.isArray(t.dependencies) && t.dependencies.length > 0);
    if (blockedTasks.length > 0) {
      bottlenecks.push({
        type: 'dependencies',
        severity: 'medium',
        title: `${blockedTasks.length} task(s) carry dependencies`,
        detail: blockedTasks.slice(0, 3).map((t) => t.title).join(', ')
      });
    }

    const blockers = bottlenecks;
    // Team-wise productivity & overdue percentage analysis
    const scopedTeams = (data.teams || []).filter(
      (team) => !filters.department || String(team.department || '').toLowerCase() === String(filters.department).toLowerCase()
    );
    const incidentsInScope = await incidentService.listIncidents(
      { department: filters.department || null, includeAllAlerts: false },
      user,
      data
    );
    const activeIncidents = incidentsInScope.filter((i) => !['resolved', 'closed'].includes(i.lifecycleStatus));
    const slaBreachedIncidents = activeIncidents.filter((i) => i.sla.overallSlaStatus === 'breached');
    const slaApproachingIncidents = activeIncidents.filter((i) => i.sla.overallSlaStatus === 'approaching_breach');
    const recurrenceSummary = await incidentService.analyzeRecurrence(user, { department: filters.department || null }, data);

    const teamProductivity =
      user.role === 'employee'
        ? []
        : scopedTeams.map((team) => {
      const memberIds = new Set([
        ...(team.managerId ? [String(team.managerId)] : []),
        ...(team.members || []).map((m) => String(m.userId))
      ]);
      const tTasks = scopedTasks.filter((t) => memberIds.has(String(t.assignedTo)));
      const tCompleted = tTasks.filter((t) => t.status === 'completed').length;
      const tActive = tTasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');
      const tOverdue = tActive.filter(
        (t) => t.status === 'overdue' || (t.deadline && new Date(t.deadline).getTime() < now)
      ).length;
      const tEstimatedHours = tActive.reduce((s, t) => s + (Number(t.estimatedHours) || 0), 0);
      const tIncidents = incidentsInScope.filter(
        (inc) =>
          (inc.assignedTo && memberIds.has(String(inc.assignedTo))) ||
          (team.department && String(inc.department || '').toLowerCase() === String(team.department).toLowerCase())
      ).length;

      return {
        teamId: String(team.id),
        name: team.name,
        department: team.department || 'General',
        managerName: data.employeeNameByUserId.get(String(team.managerId)) || null,
        memberCount: (team.members || []).length,
        totalTasks: tTasks.length,
        completedTasks: tCompleted,
        activeTasks: tActive.length,
        overdueTasks: tOverdue,
        completionRate: tTasks.length > 0 ? Math.round((tCompleted / tTasks.length) * 100) : 0,
        overdueRate: tTasks.length > 0 ? Math.round((tOverdue / tTasks.length) * 100) : 0,
        activeOverdueRate: tActive.length > 0 ? Math.round((tOverdue / tActive.length) * 100) : 0,
        estimatedHours: tEstimatedHours,
        associatedIncidents: tIncidents
      };
    });

    const teamsWithTasks = teamProductivity.filter((t) => t.totalTasks > 0);
    const topPerformingTeam =
      teamsWithTasks.length > 0
        ? [...teamsWithTasks].sort((a, b) => b.completionRate - a.completionRate || a.overdueRate - b.overdueRate)[0]
        : null;
    const highestOverdueTeam =
      teamsWithTasks.length > 0
        ? [...teamsWithTasks].sort((a, b) => b.overdueRate - a.overdueRate || b.overdueTasks - a.overdueTasks)[0]
        : null;

    // Month-over-Month comparison using explicit UTC calendar months
    const windows = computeMonthWindows(filters.asOfDate);
    const computeWindowMetrics = (win) => {
      const createdTasks = scopedTasks.filter((t) => inMonthWindow(t.createdAt, win));
      const completedInWin = scopedTasks.filter(
        (t) => t.status === 'completed' && inMonthWindow(t.updatedAt || t.deadline || t.createdAt, win)
      );
      const dueInWin = scopedTasks.filter((t) => inMonthWindow(t.deadline, win));
      const overdueInWin = dueInWin.filter(
        (t) =>
          t.status !== 'completed' &&
          t.status !== 'cancelled' &&
          (t.status === 'overdue' || new Date(t.deadline).getTime() < now)
      );
      const winIncidents = incidentsInScope.filter((i) => inMonthWindow(i.createdAt, win));
      const winHighCriticalInc = winIncidents.filter((i) => ['high', 'critical'].includes(String(i.severity).toLowerCase()));
      const winResolvedInc = incidentsInScope.filter(
        (i) => ['resolved', 'closed'].includes(i.lifecycleStatus) && inMonthWindow(i.resolvedAt || i.updatedAt, win)
      );
      const winMeetings = data.meetings.filter((m) => m.status !== 'cancelled' && inMonthWindow(m.date, win));
      const denominator = Math.max(createdTasks.length, completedInWin.length);
      return {
        tasksCreated: createdTasks.length,
        tasksCompleted: completedInWin.length,
        taskCompletionRate: denominator > 0 ? Math.round((completedInWin.length / denominator) * 100) : 0,
        tasksDue: dueInWin.length,
        overdueTasks: overdueInWin.length,
        incidentsLogged: winIncidents.length,
        highCriticalIncidents: winHighCriticalInc.length,
        incidentsResolved: winResolvedInc.length,
        meetingsCount: winMeetings.length
      };
    };

    const currStats = computeWindowMetrics(windows.currentMonth);
    const prevStats = computeWindowMetrics(windows.previousMonth);
    const monthOverMonth = {
      isPartialMonth: windows.isPartialMonth,
      comparisonBasis: windows.comparisonBasis,
      partialMonthNotice: windows.partialMonthNotice,
      dateRanges: {
        currentMonth: {
          label: windows.currentMonth.label,
          start: windows.currentMonth.start,
          end: windows.currentMonth.end,
          isPartial: windows.currentMonth.isPartial,
          daysElapsed: windows.currentMonth.daysElapsed,
          daysInMonth: windows.currentMonth.daysInMonth
        },
        previousMonth: {
          label: windows.previousMonth.label,
          start: windows.previousMonth.start,
          end: windows.previousMonth.end,
          isPartial: windows.previousMonth.isPartial,
          daysInMonth: windows.previousMonth.daysInMonth
        }
      },
      methodology:
        `${windows.partialMonthNotice} Tasks created and incidents logged are bucketed by createdAt; task completions by updatedAt; due/overdue tasks by deadline; meetings by meeting date (all UTC).`,
      metrics: {
        tasksCreated: buildDeltaMetric('Tasks Created', currStats.tasksCreated, prevStats.tasksCreated),
        tasksCompleted: buildDeltaMetric('Tasks Completed', currStats.tasksCompleted, prevStats.tasksCompleted),
        taskCompletionRate: buildDeltaMetric('Completion Velocity (%)', currStats.taskCompletionRate, prevStats.taskCompletionRate, '%'),
        overdueTasks: buildDeltaMetric('Overdue Deadlines', currStats.overdueTasks, prevStats.overdueTasks),
        incidentsLogged: buildDeltaMetric('Incidents Logged', currStats.incidentsLogged, prevStats.incidentsLogged),
        highCriticalIncidents: buildDeltaMetric('High/Critical Incidents', currStats.highCriticalIncidents, prevStats.highCriticalIncidents),
        incidentsResolved: buildDeltaMetric('Incidents Resolved', currStats.incidentsResolved, prevStats.incidentsResolved),
        meetingsCount: buildDeltaMetric('Active Meetings Scheduled', currStats.meetingsCount, prevStats.meetingsCount)
      }
    };

    // Overdue task monthly trends
    const overdueMonthMap = new Map();
    for (const t of scopedTasks) {
      if (!t.deadline) continue;
      const dt = new Date(t.deadline);
      if (Number.isNaN(dt.getTime())) continue;
      const key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
      if (!overdueMonthMap.has(key)) overdueMonthMap.set(key, { period: key, dueCount: 0, overdueCount: 0 });
      const b = overdueMonthMap.get(key);
      b.dueCount += 1;
      if (t.status !== 'completed' && t.status !== 'cancelled' && (t.status === 'overdue' || dt.getTime() < now)) {
        b.overdueCount += 1;
      }
    }
    const overdueTrends = Array.from(overdueMonthMap.values())
      .sort((a, b) => a.period.localeCompare(b.period))
      .map((b) => ({ ...b, overdueRate: b.dueCount > 0 ? Math.round((b.overdueCount / b.dueCount) * 100) : 0 }));

    // Incident analytics summary
    const incidentAnalytics = {
      totalIncidents: incidentsInScope.length,
      activeCount: activeIncidents.length,
      slaBreachedCount: slaBreachedIncidents.length,
      slaApproachingCount: slaApproachingIncidents.length,
      bySeverity: {
        critical: activeIncidents.filter((i) => i.severity === 'critical').length,
        high: activeIncidents.filter((i) => i.severity === 'high').length,
        medium: activeIncidents.filter((i) => i.severity === 'medium').length,
        low: activeIncidents.filter((i) => i.severity === 'low').length
      },
      byLifecycleStatus: activeIncidents.reduce((acc, i) => {
        acc[i.lifecycleStatus] = (acc[i.lifecycleStatus] || 0) + 1;
        return acc;
      }, {}),
      breachedOrAtRisk: [...slaBreachedIncidents, ...slaApproachingIncidents].slice(0, 8).map((i) => ({
        id: i.id,
        title: i.title,
        severity: i.severity,
        lifecycleStatus: i.lifecycleStatus,
        department: i.department,
        slaStatus: i.sla.overallSlaStatus,
        remainingHuman: i.sla.resolutionRemainingHuman,
        responsibleManagerName: i.responsibleManagerName
      })),
      recurrenceSummary: recurrenceSummary
    };

    // Meeting & attendance insights (explicitly noting missing attendance check-in records)
    const activeMeetingsList = data.meetings.filter((m) => m.status !== 'cancelled');
    const meetingInsights = {
      totalMeetings: data.meetings.length,
      scheduledCount: data.meetings.filter((m) => m.status === 'scheduled').length,
      completedCount: data.meetings.filter((m) => m.status === 'completed').length,
      cancelledCount: data.meetings.filter((m) => m.status === 'cancelled').length,
      googleMeetLinkedCount: activeMeetingsList.filter((m) => Boolean(m.meetingLink)).length,
      attendanceDataAvailable: false,
      attendanceNote:
        'Individual participant check-in attendance logs are not recorded in CentralOps meeting records; insights reflect scheduled/completed meeting counts and invitees only.'
    };

    // Operational risks ranked by impact
    const operationalRisks = [];
    if (slaBreachedIncidents.length > 0 || slaApproachingIncidents.length > 0) {
      operationalRisks.push({
        category: 'incident_sla',
        severity: slaBreachedIncidents.some((i) => i.severity === 'critical' || i.severity === 'high') ? 'critical' : 'high',
        title: `${slaBreachedIncidents.length} SLA-breached and ${slaApproachingIncidents.length} approaching-SLA incident(s)`,
        detail: [...slaBreachedIncidents, ...slaApproachingIncidents].slice(0, 3).map((i) => `#${i.id} ${i.title} (${i.sla.resolutionRemainingHuman})`).join('; ')
      });
    }
    if (highestOverdueTeam && highestOverdueTeam.overdueRate >= 25) {
      operationalRisks.push({
        category: 'team_overdue',
        severity: highestOverdueTeam.overdueRate >= 50 ? 'high' : 'medium',
        title: `${highestOverdueTeam.name} has ${highestOverdueTeam.overdueRate}% overdue task rate`,
        detail: `${highestOverdueTeam.overdueTasks} of ${highestOverdueTeam.totalTasks} tasks overdue (${highestOverdueTeam.department}).`
      });
    }
    if (overloadedStaff.length > 0) {
      operationalRisks.push({
        category: 'workload_imbalance',
        severity: 'high',
        title: `${overloadedStaff.length} employee(s) carrying high active workload`,
        detail: overloadedStaff.map((s) => `${s.name} (${s.activeTasks} active tasks, ${s.estimatedHours}h)`).join(', ')
      });
    }
    if (recurrenceSummary.recurringAreas.length > 0) {
      const topArea = recurrenceSummary.recurringAreas[0];
      operationalRisks.push({
        category: 'incident_recurrence',
        severity: 'medium',
        title: `Recurring incidents concentrated in ${topArea.area}`,
        detail: `${topArea.count} incident(s) recorded in ${topArea.area} (${topArea.reopenedTotal} reopened).`
      });
    }
    if (complianceRate < 80 && data.compliance.length > 0) {
      operationalRisks.push({
        category: 'compliance_gap',
        severity: 'medium',
        title: `Organization compliance acknowledgment at ${complianceRate}%`,
        detail: `${data.compliance.length} active policies tracked; pending staff acknowledgments detected.`
      });
    }

    // AI Interpretations clearly distinguished from calculatedMetrics
    const findings = [];
    if (totalTasks === 0) {
      findings.push('No tasks exist in this scope yet; operational completion metrics cannot identify delivery trends until tasks are logged.');
    } else {
      findings.push(`Task completion stands at ${completionRate}% (${completedTasks.length} of ${totalTasks} tasks completed, ${overdueTasks.length} active overdue).`);
    }
    if (topPerformingTeam) {
      findings.push(`Top-performing team: ${topPerformingTeam.name} (${topPerformingTeam.completionRate}% completion, ${topPerformingTeam.overdueRate}% overdue).`);
    }
    const deptsWithTasks = departmentPerformance.filter((d) => d.totalTasks > 0);
    if (deptsWithTasks.length > 0) {
      const topDept = [...deptsWithTasks].sort((a, b) => b.completionRate - a.completionRate || b.completedTasks - a.completedTasks)[0];
      findings.push(`${topDept.department} leads department task completion at ${topDept.completionRate}% across ${topDept.headcount} employee(s).`);
    }
    if (activeIncidents.length > 0) {
      findings.push(`${activeIncidents.length} active incident(s) tracked (${slaBreachedIncidents.length} SLA breached, ${slaApproachingIncidents.length} approaching SLA).`);
    }
    if (complianceRate < 100 && data.compliance.length > 0) {
      findings.push(`Policy compliance stands at ${complianceRate}%; targeted reminders are recommended.`);
    }

    const recommendations = [];
    if (slaBreachedIncidents.length > 0 || slaApproachingIncidents.length > 0) {
      recommendations.push(`Escalate or triage SLA-sensitive incident(s) (#${[...slaBreachedIncidents, ...slaApproachingIncidents][0].id}) with their responsible manager.`);
    }
    if (overdueTasks.length > 0) {
      recommendations.push(`Triage the ${overdueTasks.length} overdue task(s) first in AI Priority Queue (/priority-queue).`);
    }
    if (overloadedStaff.length > 0) {
      recommendations.push(`Redistribute active assignments away from ${overloadedStaff.map((s) => s.name).join(', ')}.`);
    }
    if (totalTasks < 5) {
      recommendations.push('Dataset is currently small; continue logging tasks, estimated hours, and meeting notes to strengthen trend precision.');
    }
    if (recommendations.length === 0) {
      recommendations.push('Delivery, incident SLA, and workload indicators are currently balanced across your scope.');
    }

    return {
      scope: data.scope,
      generatedAt: new Date().toISOString(),
      calculatedMetrics: {
        headcount: scopedEmployees.length,
        totalTasks,
        activeTasks: activeTasks.length,
        completedTasks: completedTasks.length,
        inProgressTasks: inProgressTasks.length,
        pendingTasks: pendingTasks.length,
        cancelledTasks: cancelledTasks.length,
        overdueTasks: overdueTasks.length,
        completionRate,
        complianceRate,
        activeAlerts: data.alerts.filter((a) => a.status === 'active').length,
        scheduledMeetings: activeMeetingsList.length,
        statusDistribution: [
          { name: 'Completed', value: completedTasks.length },
          { name: 'In Progress', value: inProgressTasks.length },
          { name: 'Pending', value: pendingTasks.length },
          { name: 'Cancelled', value: cancelledTasks.length }
        ],
        departmentPerformance,
        teamProductivity,
        topPerformingTeam,
        highestOverdueTeam,
        employeeProductivity,
        projectProgress,
        completionTrends,
        overdueTrends,
        monthOverMonth,
        incidentAnalytics,
        meetingInsights,
        operationalRisks,
        bottlenecks: blockers
      },
      aiInterpretations: {
        executiveSummary: findings.join(' '),
        keyFindings: findings,
        recommendations,
        methodologyNote:
          'All numbers inside calculatedMetrics are computed directly from CentralOps database records across exact date windows. Findings and recommendations represent AI-assisted operational interpretation.'
      }
    };
  }

  async answerAnalyticsQuestion(question, user) {
    const bi = await this.getBusinessIntelligence(user);
    const cfg = aiProvider.getConfig();

    if (cfg.externalLLMConfigured) {
      try {
        const res = await aiProvider.generate({
          systemPrompt: [
            'You are CentralOps Business Intelligence Analyst.',
            'Answer using ONLY the numbers inside <workspace_data>. Clearly distinguish calculated numbers from interpretation.',
            sanitizeForPrompt(bi)
          ].join('\n'),
          messages: [{ role: 'user', content: question }]
        });
        if (res?.text) {
          return {
            question,
            answer: res.text,
            provider: res.provider,
            model: res.model,
            calculatedSnapshot: {
              completionRate: bi.calculatedMetrics.completionRate,
              totalTasks: bi.calculatedMetrics.totalTasks,
              overdueTasks: bi.calculatedMetrics.overdueTasks,
              complianceRate: bi.calculatedMetrics.complianceRate
            }
          };
        }
      } catch {
        // Fall through to structured analytics answer
      }
    }

    const q = String(question || '').toLowerCase();
    const m = bi.calculatedMetrics;
    let answer = '';
    if (/\b(month|mom|last month|previous month|compare|comparison|trend)\b/.test(q)) {
      const dr = m.monthOverMonth.dateRanges;
      const rows = Object.values(m.monthOverMonth.metrics)
        .map(
          (mt) =>
            `| ${mt.label} | ${mt.current}${mt.unit} | ${mt.previous}${mt.unit} | ${mt.delta >= 0 ? `+${mt.delta}` : mt.delta}${mt.unit} | ${mt.percentChange !== null ? `${mt.percentChange}%` : 'N/A'} |`
        )
        .join('\n');
      answer =
        `### Month-over-Month Performance (${dr.currentMonth.label} vs ${dr.previousMonth.label})\n` +
        (m.monthOverMonth.isPartialMonth
          ? `- **Comparison Notice**: **Partial-month comparison** (${m.monthOverMonth.partialMonthNotice})\n`
          : '') +
        `- **Current Window**: ${dr.currentMonth.start} to ${dr.currentMonth.end}\n` +
        `- **Previous Window**: ${dr.previousMonth.start} to ${dr.previousMonth.end}\n` +
        `- **Methodology**: ${m.monthOverMonth.methodology}\n\n` +
        `| Metric | ${dr.currentMonth.label} | ${dr.previousMonth.label} | Delta | % Change |\n|---|---|---|---|---|\n${rows}\n\n` +
        `**AI Interpretation:** ${bi.aiInterpretations.executiveSummary}`;
    } else if (/\b(incident|incidents|sla|escalation|recurrence|recurring)\b/.test(q)) {
      const ia = m.incidentAnalytics;
      const momInc = m.monthOverMonth.metrics.incidentsLogged;
      const atRiskLines = ia.breachedOrAtRisk
        .map((i) => `- **#${i.id} ${i.title}** (${i.severity.toUpperCase()} · ${i.lifecycleStatus} · SLA: \`${i.slaStatus}\` · ${i.remainingHuman})`)
        .join('\n');
      answer =
        `### Measured Incident & SLA Intelligence (${bi.scope} scope)\n` +
        `- **Active Incidents**: ${ia.activeCount} (${ia.slaBreachedCount} SLA breached, ${ia.slaApproachingCount} approaching breach)\n` +
        `- **Severity Split (Active)**: Critical: ${ia.bySeverity.critical}, High: ${ia.bySeverity.high}, Medium: ${ia.bySeverity.medium}, Low: ${ia.bySeverity.low}\n` +
        `- **Month-over-Month Trend**: ${momInc.current} logged this month vs ${momInc.previous} last month (${momInc.delta >= 0 ? `+${momInc.delta}` : momInc.delta})\n` +
        (atRiskLines ? `\n**SLA Breached / Approaching Incidents:**\n${atRiskLines}\n` : '') +
        `\n**AI Interpretation:** ${bi.aiInterpretations.recommendations[0] || bi.aiInterpretations.executiveSummary}`;
    } else if (/\b(team)\b/.test(q) && m.teamProductivity?.length > 0) {
      answer =
        `### Calculated Team Productivity (${bi.scope} scope)\n` +
        m.teamProductivity
          .map(
            (t) =>
              `- **${t.name}** (${t.department}): ${t.completedTasks}/${t.totalTasks} completed (${t.completionRate}%), ${t.overdueTasks} overdue (${t.overdueRate}% overdue rate), ${t.estimatedHours}h active workload.`
          )
          .join('\n') +
        (m.topPerformingTeam ? `\n\n- **Top Performing Team**: ${m.topPerformingTeam.name} (${m.topPerformingTeam.completionRate}% completion)` : '') +
        (m.highestOverdueTeam ? `\n- **Highest Overdue % Team**: ${m.highestOverdueTeam.name} (${m.highestOverdueTeam.overdueRate}%)` : '');
    } else if (/\b(department|division)\b/.test(q)) {
      answer = m.departmentPerformance.length
        ? `**Calculated Department Metrics (${bi.scope} scope):**\n` +
          m.departmentPerformance
            .map((d) => `- **${d.department}**: ${d.headcount} active employee(s), ${d.completedTasks}/${d.totalTasks} tasks completed (${d.completionRate}%), ${d.overdueTasks} overdue.`)
            .join('\n')
        : 'No department metrics are available in your current scope.';
    } else if (/\b(employee|productivity|workload|top|performer|overloaded)\b/.test(q)) {
      answer = m.employeeProductivity.length
        ? `**Calculated Employee Productivity (${bi.scope} scope):**\n` +
          m.employeeProductivity
            .slice(0, 6)
            .map((e) => `- **${e.name}** (${e.department}): ${e.completedTasks} completed, ${e.activeTasks} active (${e.estimatedHours}h est.), ${e.overdueTasks} overdue.`)
            .join('\n')
        : 'No employee productivity records found in your scope.';
    } else if (/\b(project|bottleneck|risk|overdue|delay|attention)\b/.test(q)) {
      answer =
        `**Calculated Risks & Bottlenecks (${bi.scope} scope):**\n` +
        (m.operationalRisks.length
          ? m.operationalRisks.map((r) => `- [${r.severity.toUpperCase()}] **${r.title}**: ${r.detail}`).join('\n')
          : '- No critical operational risks detected in current records.') +
        `\n\n**Project Health:**\n` +
        m.projectProgress
          .map((p) => `- **${p.projectName}**: ${p.completed}/${p.total} completed (${p.avgProgress}% avg progress, ${p.overdue} overdue, status: ${p.health}).`)
          .join('\n');
    } else {
      answer =
        `**Calculated Metrics Summary (${bi.scope} scope):**\n` +
        `- Tasks: ${m.completedTasks}/${m.totalTasks} completed (${m.completionRate}%), ${m.activeTasks} active, ${m.overdueTasks} overdue\n` +
        `- Active Incidents: ${m.incidentAnalytics.activeCount} (${m.incidentAnalytics.slaBreachedCount} breached, ${m.incidentAnalytics.slaApproachingCount} approaching SLA)\n` +
        `- Headcount: ${m.headcount} employee(s) | Compliance: ${m.complianceRate}% | Active Alerts: ${m.activeAlerts}\n\n` +
        `**AI Interpretation:** ${bi.aiInterpretations.executiveSummary}`;
    }

    return {
      question,
      answer,
      provider: 'local-engine',
      model: 'centralops-grounded-v2',
      calculatedSnapshot: {
        completionRate: m.completionRate,
        totalTasks: m.totalTasks,
        overdueTasks: m.overdueTasks,
        complianceRate: m.complianceRate
      }
    };
  }

  async commandSearch(query, user) {
    const q = String(query || '').trim().toLowerCase();
    const data = await scopedContextService.loadScopedWorkspaceData(user);

    const modules = MODULE_CATALOG.filter((m) => m.roles.includes(user.role)).filter(
      (m) => !q || m.label.toLowerCase().includes(q) || m.keywords.includes(q)
    );

    const employees =
      user.role === 'employee'
        ? []
        : data.employees
            .filter((e) => !q || `${e.name} ${e.email} ${e.department} ${e.position} ${(e.skills || []).join(' ')}`.toLowerCase().includes(q))
            .slice(0, 5)
            .map((e) => ({
              id: e.id,
              userId: e.userId,
              name: e.name,
              department: e.department,
              position: e.position,
              route: '/employees'
            }));

    const tasks = data.tasks
      .filter((t) => !q || `${t.title} ${t.description} ${t.projectName || ''}`.toLowerCase().includes(q))
      .slice(0, 5)
      .map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        priority: t.priority,
        assigneeName: data.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned',
        route: '/tasks'
      }));

    const meetings = data.meetings
      .filter((m) => !q || `${m.title} ${m.description || ''} ${m.location || ''}`.toLowerCase().includes(q))
      .slice(0, 5)
      .map((m) => ({
        id: m.id,
        title: m.title,
        date: m.date,
        startTime: m.startTime,
        status: m.status,
        route: '/meetings'
      }));

    const quickActions = [];
    if (user.role !== 'employee') {
      if (!q || /create|task|assign|new/.test(q)) {
        quickActions.push({ id: 'ai-create-task', label: 'Create a task via AI Assistant', prompt: query && /task/.test(q) ? query : 'Create a task', route: '/ai-assistant' });
      }
      if (!q || /meeting|schedule|calendar/.test(q)) {
        quickActions.push({ id: 'ai-schedule-meeting', label: 'Schedule a meeting via AI Assistant', prompt: query && /meeting|schedule/.test(q) ? query : 'Schedule a meeting with my team', route: '/ai-assistant' });
      }
    }
    if (!q || /priorit|urgent|summary|report/.test(q)) {
      quickActions.push({ id: 'ai-priorities', label: 'Summarize current priorities', prompt: 'What are the most urgent priorities?', route: '/ai-assistant' });
    }

    return {
      query,
      scope: data.scope,
      modules: modules.slice(0, 6),
      employees,
      tasks,
      meetings,
      quickActions
    };
  }
}

module.exports = new IntelligenceService();
