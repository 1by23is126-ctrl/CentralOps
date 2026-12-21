const employeeService = require('../../employeeService');
const taskService = require('../../taskService');
const teamService = require('../../teamService');
const dbService = require('../../../utils/dbService');
const scopedContextService = require('../scopedContextService');
const intelligenceService = require('../intelligenceService');
const { similarityScore } = require('../nlNormalizer');
const {
  resolveDateISO,
  resolveDepartment,
  resolveEmployee,
  resolveMultipleEmployees,
  resolveTask,
  resolveTeam
} = require('../nlEntityResolver');

const VALID_TASK_STATUSES = ['pending', 'in-progress', 'in-review', 'blocked', 'completed', 'cancelled'];
const VALID_TASK_PRIORITIES = ['low', 'medium', 'high', 'critical'];
const VALID_EMPLOYEE_STATUSES = ['active', 'leave', 'inactive'];

function resolveAssigneeFromPromptOrArgs(promptText, args, data, memoryContext) {
  if (args?.assignedTo) {
    const byId = data.employees.find(
      (e) => String(e.userId) === String(args.assignedTo) || String(e.id) === String(args.assignedTo)
    );
    if (byId) {
      return { assignee: byId, explicitMatch: true, reason: `Matched specified assignee ${byId.name}.` };
    }
  }
  if (args?.assigneeName) {
    const res = resolveEmployee(args.assigneeName, data.employees, memoryContext);
    if (res.ambiguous) {
      return { assignee: null, ambiguous: res.ambiguous, explicitMatch: true };
    }
    if (res.employee) {
      return { assignee: res.employee, explicitMatch: true, reason: `Matched employee "${res.employee.name}".` };
    }
  }

  // Handle "reassign ... from <A> to <B>" by checking <B> first
  if (args?.preferTargetAfterTo) {
    const toMatch = String(promptText || '').match(/\bfrom\s+.+?\s+to\s+([a-z][a-z\s.'-]{1,40}?)(?:[.,!]|$)/i);
    if (toMatch?.[1]) {
      const targetRes = resolveEmployee(toMatch[1].trim(), data.employees, memoryContext);
      if (targetRes.ambiguous) {
        return { assignee: null, ambiguous: targetRes.ambiguous, explicitMatch: true };
      }
      if (targetRes.employee) {
        return {
          assignee: targetRes.employee,
          explicitMatch: true,
          reason: `Matched target assignee "${targetRes.employee.name}".`
        };
      }
    }
  }

  const direct = resolveEmployee(promptText, data.employees, memoryContext);
  if (direct.ambiguous) {
    return { assignee: null, ambiguous: direct.ambiguous, explicitMatch: true };
  }
  if (direct.employee) {
    return {
      assignee: direct.employee,
      explicitMatch: true,
      reason: `Matched employee "${direct.employee.name}" from your request.`
    };
  }

  // Speech-to-text / typo fuzzy fallback on candidate name tokens
  const nameTokenMatch = String(promptText || '').match(
    /\b(?:for|to|assign|give|reassign(?:\s+.*\s+to)?)\s+([a-z][a-z.'-]{2,25})\b/i
  );
  if (nameTokenMatch?.[1]) {
    const cand = nameTokenMatch[1].trim();
    const stopWords = new Set(['the', 'this', 'that', 'task', 'high', 'medium', 'low', 'critical', 'new', 'team', 'priority', 'frontend', 'backend']);
    if (!stopWords.has(cand.toLowerCase())) {
      const scored = (data.employees || [])
        .map((emp) => {
          const full = String(emp.name || '');
          const first = full.split(/\s+/)[0] || '';
          const score = Math.max(similarityScore(cand, full), similarityScore(cand, first));
          return { emp, score };
        })
        .filter((x) => x.score >= 0.72)
        .sort((a, b) => b.score - a.score);
      if (scored.length === 1 || (scored.length > 1 && scored[0].score - scored[1].score >= 0.12)) {
        return {
          assignee: scored[0].emp,
          explicitMatch: true,
          reason: `Matched employee "${scored[0].emp.name}" (fuzzy match for "${cand}").`
        };
      }
    }
  }

  const lower = String(promptText || '').toLowerCase();
  const activeTasks = data.tasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');

  // Team match
  const matchedTeam = resolveTeam(promptText, data.teams || [], memoryContext);
  if (matchedTeam && Array.isArray(matchedTeam.members) && matchedTeam.members.length > 0) {
    const memberIds = new Set(matchedTeam.members.map((m) => String(m.userId)));
    const candidateEmps = data.employees.filter((e) => memberIds.has(String(e.userId)));
    if (candidateEmps.length > 0) {
      candidateEmps.sort((a, b) => {
        const loadA = activeTasks.filter((t) => String(t.assignedTo) === String(a.userId)).length;
        const loadB = activeTasks.filter((t) => String(t.assignedTo) === String(b.userId)).length;
        return loadA - loadB;
      });
      const picked = candidateEmps[0];
      const load = activeTasks.filter((t) => String(t.assignedTo) === String(picked.userId)).length;
      return {
        assignee: picked,
        teamName: matchedTeam.name,
        explicitMatch: true,
        reason: `Selected ${picked.name} from team "${matchedTeam.name}" (${load} active task(s)).`
      };
    }
  }

  // Department match
  const deptName = resolveDepartment(promptText, data);
  if (deptName) {
    const deptEmps = data.employees.filter((e) => e.department === deptName && e.status === 'active');
    if (deptEmps.length > 0) {
      deptEmps.sort((a, b) => {
        const loadA = activeTasks.filter((t) => String(t.assignedTo) === String(a.userId)).length;
        const loadB = activeTasks.filter((t) => String(t.assignedTo) === String(b.userId)).length;
        return loadA - loadB;
      });
      const picked = deptEmps[0];
      const load = activeTasks.filter((t) => String(t.assignedTo) === String(picked.userId)).length;
      return {
        assignee: picked,
        teamName: deptName,
        explicitMatch: true,
        reason: `Selected ${picked.name} from ${deptName} (${load} active task(s), lowest current workload in department).`
      };
    }
  }

  // Skill/workload heuristic fallback
  const scored = data.employees
    .filter((emp) => emp.status === 'active')
    .map((emp) => {
      const load = activeTasks.filter((t) => String(t.assignedTo) === String(emp.userId)).length;
      const profile = `${emp.department || ''} ${emp.position || ''} ${(emp.skills || []).join(' ')}`.toLowerCase();
      let bonus = 0;
      if (/\b(dev|login|bug|eng|api|backend|frontend|auth|staging|database|oauth|redis)\b/.test(lower) && /dev|eng|tech|system|software/.test(profile)) bonus += 20;
      if (/\b(report|ops|sla|compliance|operations|support)\b/.test(lower) && /ops|operations|analy|report|compliance|support/.test(profile)) bonus += 20;
      if (/\b(qa|test|regression|automation|playwright)\b/.test(lower) && /qa|quality|test|automation/.test(profile)) bonus += 20;
      return { emp, score: bonus - load * 3, load };
    });
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]?.emp || null;
  if (!best) return { assignee: null, explicitMatch: false, reason: 'No active employee found in your authorized scope.' };
  return {
    assignee: best,
    explicitMatch: false,
    reason: `Recommended ${best.name} (${best.department}, ${scored[0].load} active task(s)) based on authorized scope & workload.`
  };
}

function registerWorkforceAndTaskTools(registry) {
  // ==================== EMPLOYEE TOOLS ====================
  registry.registerTool({
    name: 'create_employee',
    module: 'employees',
    label: 'Onboard New Employee',
    description: 'Create/onboard a new employee user account and directory profile.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Full name of the employee' },
        email: { type: 'string', description: 'Corporate email address' },
        department: { type: 'string', description: 'Department name' },
        position: { type: 'string', description: 'Job title / position' },
        role: { type: 'string', enum: ['employee', 'manager', 'admin'] },
        phone: { type: 'string' },
        skills: { type: 'array', items: { type: 'string' } }
      },
      required: ['name', 'email', 'department', 'position']
    },
    examples: ['Add a new employee Priya Sharma priya.sharma@nexoratech.in in Engineering as Backend Engineer'],
    async prepare({ promptText, args, user, data, ClarificationError }) {
      const text = String(promptText || '');
      const emailMatch = text.match(/\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i);
      const email = (args.email || emailMatch?.[1] || '').trim().toLowerCase();

      let department = args.department || resolveDepartment(text, data);
      if (!department && user.role === 'manager' && data.departments?.length === 1) {
        department = data.departments[0].name;
      }

      let name = (args.name || '').trim();
      if (!name) {
        const namedMatch = text.match(
          /\b(?:named|employee|onboard|hire|add)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/
        );
        if (namedMatch && !/^(New Employee|Team Member)$/i.test(namedMatch[1])) {
          name = namedMatch[1].trim();
        }
      }

      let position = (args.position || '').trim();
      if (!position) {
        const posMatch = text.match(/\b(?:as|position|role|title)\s+(?:an?\s+)?([A-Za-z][A-Za-z\s/&]{2,40}?)(?:\s+(?:in|with|email|at|under)\b|$|[,.])/i);
        if (posMatch) {
          position = posMatch[1].trim();
        }
      }

      const requestedRole = args.role || (/\bmanager\b/i.test(position) ? 'manager' : 'employee');
      const role = user.role === 'admin' ? requestedRole : 'employee';

      const missing = [];
      if (!name) missing.push('full name');
      if (!email) missing.push('email address');
      if (!department) missing.push('department');
      if (!position) missing.push('job position/title');

      if (missing.length > 0) {
        throw new ClarificationError(
          `To onboard a new employee, please provide the missing details: **${missing.join(', ')}** (e.g., \`Priya Sharma, priya.sharma@nexoratech.in, Engineering, Backend Engineer\`).`,
          {
            toolName: 'create_employee',
            missingFields: missing,
            draftArgs: { name, email, department, position, role }
          }
        );
      }

      return {
        actionLabel: 'Onboard New Employee',
        summary: `Create employee profile & login for **${name}** (${email}) as **${position}** in **${department}** (role: ${role}).`,
        reasoning: `Validated onboarding fields within ${user.role.toUpperCase()} authorization.`,
        warnings: ['Creates an active user account with default onboarding credentials.'],
        args: {
          name,
          email,
          department,
          position,
          role,
          managerId: args.managerId || (user.role === 'manager' ? String(user.id) : null),
          skills: Array.isArray(args.skills) ? args.skills : []
        }
      };
    },
    async execute({ args, user }) {
      if (user.role === 'manager' && args.role === 'admin') {
        const err = new Error('Managers cannot create administrator accounts.');
        err.statusCode = 403;
        throw err;
      }
      if (user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(user);
        const allowedDepts = new Set((scoped.departments || []).map((d) => d.name));
        if (allowedDepts.size > 0 && !allowedDepts.has(args.department)) {
          const err = new Error(`You can only onboard employees into your managed department(s): ${[...allowedDepts].join(', ')}.`);
          err.statusCode = 403;
          throw err;
        }
      }

      const employee = await employeeService.createEmployee(
        {
          name: String(args.name).trim(),
          email: String(args.email).trim().toLowerCase(),
          department: String(args.department).trim(),
          position: String(args.position).trim(),
          role: user.role === 'admin' ? args.role || 'employee' : 'employee',
          managerId: args.managerId || null,
          skills: Array.isArray(args.skills) ? args.skills : []
        },
        user.id
      );

      return {
        recordType: 'employee',
        recordId: employee.id,
        route: '/employees',
        message: `Employee **${employee.name}** (${employee.email}) onboarded in **${employee.department}** as **${employee.position}**.`,
        record: scopedContextService.sanitizeEmployee(employee)
      };
    }
  });

  registry.registerTool({
    name: 'update_employee',
    module: 'employees',
    label: 'Update Employee Record',
    description: 'Update an existing employee position, department, status (active/leave), phone, or skills.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        employeeId: { type: 'string' },
        employeeName: { type: 'string' },
        position: { type: 'string' },
        department: { type: 'string' },
        status: { type: 'string', enum: ['active', 'leave'] },
        phone: { type: 'string' },
        skills: { type: 'array', items: { type: 'string' } }
      }
    },
    async prepare({ promptText, args, user, data, memoryContext, ClarificationError }) {
      let target = null;
      if (args.employeeId) {
        target = data.allEmployees.find(
          (e) => String(e.id) === String(args.employeeId) || String(e.userId) === String(args.employeeId)
        );
      }
      if (!target) {
        const res = resolveEmployee(args.employeeName || promptText, data.allEmployees, memoryContext);
        if (res.ambiguous) {
          throw new ClarificationError(
            `Multiple employees match that name (${res.ambiguous.map((e) => e.name).join(', ')}). Which employee should I update?`,
            { toolName: 'update_employee', missingFields: ['employee'], draftArgs: args }
          );
        }
        target = res.employee;
      }

      if (!target) {
        throw new ClarificationError(
          'Which employee would you like to update? Please mention their full name or employee ID.',
          { toolName: 'update_employee', missingFields: ['employee'], draftArgs: args }
        );
      }

      const updates = {};
      const lower = String(promptText || '').toLowerCase();
      if (args.status && VALID_EMPLOYEE_STATUSES.includes(args.status)) {
        updates.status = args.status;
      } else if (/\bon\s+leave\b|\bmark\s+.*\bleave\b|\bstatus\s+(?:to\s+)?leave\b/.test(lower)) {
        updates.status = 'leave';
      } else if (/\bstatus\s+(?:to\s+)?active\b|\bback\s+from\s+leave\b|\breactivate\b/.test(lower)) {
        updates.status = 'active';
      }

      if (args.position) {
        updates.position = String(args.position).trim();
      } else {
        const posMatch = String(promptText || '').match(
          /\b(?:promote|title|position|role)\s+(?:to|as)\s+([A-Za-z][A-Za-z0-9\s/&.-]{2,45}?)(?:\s+(?:in|and)\b|$|[,.])/i
        );
        if (posMatch) updates.position = posMatch[1].trim();
      }

      const dept = args.department || (/\b(?:transfer|move|department)\b/i.test(lower) ? resolveDepartment(promptText, data) : null);
      if (dept) updates.department = dept;
      if (args.phone) updates.phone = String(args.phone).trim();
      if (Array.isArray(args.skills) && args.skills.length > 0) updates.skills = args.skills;

      if (Object.keys(updates).length === 0) {
        throw new ClarificationError(
          `What change should I apply to **${target.name}**? (e.g., new position/title, department transfer, or status \`active\` / \`leave\`)`,
          {
            toolName: 'update_employee',
            missingFields: ['updates'],
            draftArgs: { employeeId: String(target.id), employeeName: target.name }
          }
        );
      }

      const changeDesc = Object.entries(updates)
        .map(([k, v]) => `${k}: "${Array.isArray(v) ? v.join(', ') : v}"`)
        .join(', ');

      return {
        actionLabel: 'Update Employee Profile',
        summary: `Update **${target.name}** (#${target.id}) — ${changeDesc}.`,
        reasoning: `Matched ${target.name} in your ${user.role.toUpperCase()} scope.`,
        warnings: [],
        args: {
          employeeId: String(target.id),
          employeeName: target.name,
          updates
        }
      };
    },
    async execute({ args, user }) {
      if (user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(user);
        const allowed = new Set(scoped.allEmployees.map((e) => String(e.id)));
        if (!allowed.has(String(args.employeeId))) {
          const err = new Error('You can only update employees within your managed team.');
          err.statusCode = 403;
          throw err;
        }
      }
      const updated = await employeeService.updateEmployee(String(args.employeeId), { ...args.updates }, user.id);
      return {
        recordType: 'employee',
        recordId: updated.id,
        route: '/employees',
        message: `Employee **${updated.name}** updated successfully.`,
        record: scopedContextService.sanitizeEmployee(updated)
      };
    }
  });

  registry.registerTool({
    name: 'deactivate_employee',
    module: 'employees',
    label: 'Deactivate Employee Account',
    description: 'Deactivate/offboard an employee record and disable their login access.',
    allowedRoles: ['admin'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'destructive',
    parameters: {
      type: 'object',
      properties: {
        employeeId: { type: 'string' },
        employeeName: { type: 'string' }
      }
    },
    async prepare({ promptText, args, user, data, memoryContext, ClarificationError }) {
      const res = resolveEmployee(args.employeeName || promptText, data.allEmployees, memoryContext);
      const target =
        (args.employeeId && data.allEmployees.find((e) => String(e.id) === String(args.employeeId))) ||
        res.employee;

      if (res.ambiguous) {
        throw new ClarificationError(
          `Multiple employees match (${res.ambiguous.map((e) => e.name).join(', ')}). Specify the exact full name to deactivate.`,
          { toolName: 'deactivate_employee', missingFields: ['employee'] }
        );
      }
      if (!target) {
        throw new ClarificationError(
          'Which employee account should be deactivated? Provide their full name or employee ID.',
          { toolName: 'deactivate_employee', missingFields: ['employee'] }
        );
      }
      if (String(target.userId) === String(user.id)) {
        const err = new Error('You cannot deactivate your own active administrator account.');
        err.statusCode = 400;
        throw err;
      }

      return {
        actionLabel: 'Deactivate Employee',
        riskLevel: 'destructive',
        summary: `Deactivate **${target.name}** (${target.position}, ${target.department}) and revoke active login access.`,
        reasoning: 'Admin-only offboarding operation.',
        warnings: ['Destructive/sensitive action: immediately disables the user account.'],
        args: { employeeId: String(target.id), employeeName: target.name }
      };
    },
    async execute({ args, user }) {
      const updated = await employeeService.deleteEmployee(String(args.employeeId), user.id);
      return {
        recordType: 'employee',
        recordId: updated.id,
        route: '/employees',
        message: `Employee **${args.employeeName || updated.name}** has been deactivated.`,
        record: scopedContextService.sanitizeEmployee(updated)
      };
    }
  });

  // ==================== TASK TOOLS ====================
  registry.registerTool({
    name: 'create_task',
    module: 'tasks',
    label: 'Create New Task',
    description: 'Create and assign a new task with priority, project, and deadline.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        projectName: { type: 'string' },
        assignedTo: { type: 'string' },
        assigneeName: { type: 'string' },
        priority: { type: 'string', enum: VALID_TASK_PRIORITIES },
        deadline: { type: 'string' },
        estimatedHours: { type: 'number' }
      },
      required: ['title']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const resolvedAssignee = resolveAssigneeFromPromptOrArgs(promptText, args, data, memoryContext);
      if (resolvedAssignee.ambiguous) {
        throw new ClarificationError(
          `Multiple employees matched (${resolvedAssignee.ambiguous.map((e) => e.name).join(', ')}). Who should receive this task?`,
          { toolName: 'create_task', missingFields: ['assignedTo'], draftArgs: args }
        );
      }
      const { assignee, teamName, explicitMatch, reason } = resolvedAssignee;
      if (!assignee) {
        const error = new Error('Could not find an eligible assignee inside your authorized scope.');
        error.statusCode = 400;
        throw error;
      }

      const matchedProject =
        (args.projectName && { name: args.projectName }) ||
        (data.projects || []).find(
          (p) => p.name && String(promptText).toLowerCase().includes(String(p.name).toLowerCase())
        );

      const priority =
        args.priority && VALID_TASK_PRIORITIES.includes(args.priority)
          ? args.priority
          : /\bcritical\b/i.test(promptText)
            ? 'critical'
            : /\b(urgent|asap|high|fix|outage|bug)\b/i.test(promptText)
              ? 'high'
              : /\blow\b/i.test(promptText)
                ? 'low'
                : 'medium';

      const strippedPrompt = String(promptText || '')
        .replace(/^(?:hey\s+|ok\s+|okay\s+|hi\s+)?central\s*ops[,:\s]+/i, '')
        .trim();

      let cleanedTitle = String(args.title || strippedPrompt || '')
        .replace(/^(?:please\s+)?(?:create|add|make|assign|open|give)\s+(?:a\s+)?(?:new\s+)?(?:(?:critical|high|medium|low)[-\s]*)?(?:priority\s+)?task\s*(?:for\s+the\s+[\w\s]+?team\s*|for\s+[a-z][a-z.'-]+(?:\s+[a-z][a-z.'-]+)?\s*)?(?:to\s+)?/i, '')
        .replace(/^(?:please\s+)?(?:assign|give)\s+(?:the\s+[\w\s]+?team|[a-z][a-z.'-]+(?:\s+[a-z][a-z.'-]+)?)\s+(?:a\s+)?(?:(?:critical|high|medium|low)[-\s]*)?(?:priority\s+)?(?:task\s+to\s+|the\s+responsibility\s+of\s+|to\s+)/i, '')
        .replace(/\b(?:and\s+)?notify\s+(?:him|her|them|the\s+assignee)\b/gi, '')
        .replace(/\bmake\s+it\s+(?:critical|high|medium|low)\s*(?:priority)?\b/gi, '')
        .replace(/\bby\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|next\s+week|\d{4}-\d{2}-\d{2})\b/i, '')
        .replace(/[.,;]+$/, '')
        .trim();

      if (!cleanedTitle || cleanedTitle.length < 3) {
        throw new ClarificationError(
          'Please specify what the task should be (for example: "Create a task for Ananya Menon to review FinTrack regression by Friday").',
          {
            toolName: 'create_task',
            missingFields: ['title'],
            draftArgs: {
              assignedTo: String(assignee.userId),
              assigneeName: assignee.name,
              priority,
              ...(args.deadline ? { deadline: args.deadline } : {})
            }
          }
        );
      }

      const contentGenerationService = require('../contentGenerationService');
      const generatedTask = await contentGenerationService.generateTaskContent({
        rawPrompt: promptText,
        topic: cleanedTitle,
        tone: args.tone || memoryContext?.workingState?.tone || 'standard',
        userProvidedTitle: args.title ? String(args.title).trim() : null,
        userProvidedDescription: args.description ? String(args.description).trim() : null
      });
      const title = generatedTask.title;
      const deadlineDate = args.deadline
        ? String(args.deadline).slice(0, 10)
        : resolveDateISO(promptText, { defaultOffsetDays: 3 }).date;

      return {
        actionLabel: 'Create New Task',
        summary: `Create task "${title}" assigned to ${assignee.name} (due ${deadlineDate}, ${priority} priority).`,
        reasoning: reason,
        warnings: explicitMatch ? [] : ['No specific employee or team was named; confirm the suggested assignee before executing.'],
        args: {
          title,
          description: generatedTask.description,
          projectName: matchedProject?.name || teamName || assignee.department || 'Operations',
          assignedTo: String(assignee.userId),
          assigneeName: assignee.name,
          priority,
          deadline: deadlineDate.includes('T') ? deadlineDate : `${deadlineDate}T17:00:00.000Z`,
          estimatedHours: Number(args.estimatedHours) || 8
        }
      };
    },
    async execute({ args, user }) {
      if (!String(args.title || '').trim() || !args.assignedTo || !args.deadline) {
        const error = new Error('Task title, assignee, and deadline are required.');
        error.statusCode = 400;
        throw error;
      }
      if (!VALID_TASK_PRIORITIES.includes(args.priority || 'medium')) {
        const error = new Error(`Invalid priority "${args.priority}".`);
        error.statusCode = 400;
        throw error;
      }
      if (user.role === 'manager') {
        const data = await scopedContextService.loadScopedWorkspaceData(user);
        const allowedIds = new Set(data.employees.map((e) => String(e.userId)));
        if (!allowedIds.has(String(args.assignedTo))) {
          const error = new Error('You can only assign tasks to employees within your managed team.');
          error.statusCode = 403;
          throw error;
        }
      }

      const task = await taskService.createTask(
        {
          title: String(args.title).trim(),
          description: args.description || args.title,
          projectName: args.projectName || 'Operations',
          assignedTo: String(args.assignedTo),
          priority: args.priority || 'medium',
          deadline: args.deadline,
          estimatedHours: Number(args.estimatedHours) || 8
        },
        user.id
      );
      if (!task || !task.id) {
        throw new Error('Task service did not return a created task record.');
      }

      const persisted = await dbService.findById('tasks', String(task.id));
      if (!persisted) {
        throw new Error('Task creation verification failed: persisted task record not found.');
      }

      return {
        recordType: 'task',
        recordId: persisted.id,
        verified: true,
        route: '/tasks',
        message: `Task #${persisted.id} ("${persisted.title}") created and assigned successfully.`,
        record: persisted
      };
    }
  });

  registry.registerTool({
    name: 'assign_task',
    module: 'tasks',
    label: 'Reassign Task',
    description: 'Assign or reassign an existing task to an employee.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        assignedTo: { type: 'string' },
        assigneeName: { type: 'string' }
      },
      required: ['taskId', 'assignedTo']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const task =
        (args.taskId && data.tasks.find((t) => String(t.id) === String(args.taskId))) ||
        resolveTask(promptText, data.tasks, memoryContext);

      if (!task) {
        throw new ClarificationError(
          'Which task would you like to assign? Specify a task ID (e.g., `Assign task #1 to Ananya Menon`) or list overdue tasks first.',
          { toolName: 'assign_task', missingFields: ['taskId'], draftArgs: args }
        );
      }

      const resolved = resolveAssigneeFromPromptOrArgs(
        promptText,
        { ...args, preferTargetAfterTo: true },
        data,
        memoryContext
      );
      if (resolved.ambiguous) {
        throw new ClarificationError(
          `Multiple employees matched (${resolved.ambiguous.map((e) => e.name).join(', ')}). Which employee should receive task #${task.id}?`,
          { toolName: 'assign_task', missingFields: ['assignedTo'], draftArgs: { taskId: String(task.id) } }
        );
      }
      const { assignee, explicitMatch, reason } = resolved;
      if (!assignee) {
        throw new ClarificationError(
          `Which employee in your scope should "${task.title}" (#${task.id}) be assigned to?`,
          { toolName: 'assign_task', missingFields: ['assignedTo'], draftArgs: { taskId: String(task.id) } }
        );
      }

      return {
        actionLabel: 'Reassign Task',
        summary: `Assign task "${task.title}" (#${task.id}) to ${assignee.name}.`,
        reasoning: reason,
        warnings: explicitMatch ? [] : ['No employee was explicitly named; confirm the recommended assignee before executing.'],
        args: {
          taskId: String(task.id),
          taskTitle: task.title,
          assignedTo: String(assignee.userId),
          assigneeName: assignee.name
        }
      };
    },
    async execute({ args, user }) {
      if (!args.taskId || !args.assignedTo) {
        const error = new Error('Task ID and target assignee are required.');
        error.statusCode = 400;
        throw error;
      }
      if (user.role === 'manager') {
        const data = await scopedContextService.loadScopedWorkspaceData(user);
        const allowedTaskIds = new Set(data.tasks.map((t) => String(t.id)));
        const allowedEmpIds = new Set(data.employees.map((e) => String(e.userId)));
        if (!allowedTaskIds.has(String(args.taskId))) {
          const error = new Error('You can only reassign tasks within your authorized team scope.');
          error.statusCode = 403;
          throw error;
        }
        if (!allowedEmpIds.has(String(args.assignedTo))) {
          const error = new Error('You can only assign tasks to employees within your managed team.');
          error.statusCode = 403;
          throw error;
        }
      }

      const task = await taskService.updateTask(
        String(args.taskId),
        { assignedTo: String(args.assignedTo) },
        user.id
      );
      if (!task || !task.id) {
        throw new Error('Task service did not return the updated task record.');
      }
      return {
        recordType: 'task',
        recordId: task.id,
        route: '/tasks',
        message: `Task #${task.id} ("${task.title}") assigned successfully.`,
        record: task
      };
    }
  });

  registry.registerTool({
    name: 'update_task_status',
    module: 'tasks',
    label: 'Update Task Status',
    description: 'Update the status (pending, in-progress, in-review, blocked, completed, cancelled) of an existing task.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        status: { type: 'string', enum: VALID_TASK_STATUSES },
        progress: { type: 'number' }
      },
      required: ['taskId', 'status']
    },
    async prepare({ promptText, args, user, data, memoryContext, ClarificationError }) {
      const task =
        (args.taskId && data.tasks.find((t) => String(t.id) === String(args.taskId))) ||
        resolveTask(promptText, data.tasks, memoryContext);

      if (!task) {
        throw new ClarificationError(
          'Which task would you like to update? Please include the task number or title (e.g., `Mark task #1 as completed`).',
          { toolName: 'update_task_status', missingFields: ['taskId'], draftArgs: args }
        );
      }

      const lower = String(promptText || '').toLowerCase();
      let nextStatus = args.status && VALID_TASK_STATUSES.includes(args.status) ? args.status : null;
      if (!nextStatus) {
        if (/\b(completed|complete|done|finish|finished|close)\b/.test(lower)) nextStatus = 'completed';
        else if (/\b(in[- ]?progress|started|start|working)\b/.test(lower)) nextStatus = 'in-progress';
        else if (/\b(in[- ]?review|review)\b/.test(lower)) nextStatus = 'in-review';
        else if (/\b(blocked|block|stuck|on[- ]?hold|hold|pause|paused)\b/.test(lower)) nextStatus = 'blocked';
        else if (/\b(pending|reopen)\b/.test(lower)) nextStatus = 'pending';
        else if (/\b(cancelled|cancel)\b/.test(lower)) nextStatus = 'cancelled';
      }

      if (!nextStatus) {
        throw new ClarificationError(
          `What status should task #${task.id} ("${task.title}") be updated to? (pending, in-progress, in-review, blocked, completed, or cancelled)`,
          { toolName: 'update_task_status', missingFields: ['status'], draftArgs: { taskId: String(task.id) } }
        );
      }

      if (user.role === 'employee' && String(task.assignedTo) !== String(user.id)) {
        const error = new Error('Employees can only update the status of tasks assigned to themselves.');
        error.statusCode = 403;
        throw error;
      }

      return {
        actionLabel: 'Update Task Status',
        summary: `Update task #${task.id} ("${task.title}") from "${task.status}" to "${nextStatus}".`,
        reasoning: `Matched task #${task.id} in your authorized scope.`,
        warnings: nextStatus === 'cancelled' ? ['Cancelling a task removes it from active delivery tracking.'] : [],
        args: {
          taskId: String(task.id),
          taskTitle: task.title,
          status: nextStatus,
          ...(nextStatus === 'completed' ? { progress: 100 } : args.progress !== undefined ? { progress: Number(args.progress) } : {})
        }
      };
    },
    async execute({ args, user }) {
      if (!args.taskId || !VALID_TASK_STATUSES.includes(args.status)) {
        const error = new Error('Valid task ID and target status are required.');
        error.statusCode = 400;
        throw error;
      }
      const existingTask = await taskService.getTaskById(String(args.taskId));
      if (user.role === 'employee' && String(existingTask.assignedTo) !== String(user.id)) {
        const error = new Error('Employees can only update tasks assigned to themselves.');
        error.statusCode = 403;
        throw error;
      }
      if (user.role === 'manager') {
        const data = await scopedContextService.loadScopedWorkspaceData(user);
        const allowedTaskIds = new Set(data.tasks.map((t) => String(t.id)));
        if (!allowedTaskIds.has(String(args.taskId))) {
          const error = new Error('You can only update tasks within your authorized team scope.');
          error.statusCode = 403;
          throw error;
        }
      }
      const patch = {
        status: args.status,
        ...(args.status === 'completed'
          ? { progress: 100 }
          : args.progress !== undefined
            ? { progress: Number(args.progress) }
            : {})
      };
      const task = await taskService.updateTask(String(args.taskId), patch, user.id);
      if (!task || !task.id) {
        throw new Error('Task service did not return the updated task record.');
      }
      return {
        recordType: 'task',
        recordId: task.id,
        route: '/tasks',
        message: `Task #${task.id} ("${task.title}") status updated to "${task.status}".`,
        record: task
      };
    }
  });

  registry.registerTool({
    name: 'update_task',
    module: 'tasks',
    label: 'Update Task Details',
    description: 'Update task priority, deadline, progress percentage, title, or project.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        priority: { type: 'string', enum: VALID_TASK_PRIORITIES },
        deadline: { type: 'string' },
        progress: { type: 'number' },
        title: { type: 'string' },
        projectName: { type: 'string' }
      },
      required: ['taskId']
    },
    async prepare({ promptText, args, user, data, memoryContext, ClarificationError }) {
      const task =
        (args.taskId && data.tasks.find((t) => String(t.id) === String(args.taskId))) ||
        resolveTask(promptText, data.tasks, memoryContext);

      if (!task) {
        throw new ClarificationError(
          'Which task should I update? Please specify the task number or title.',
          { toolName: 'update_task', missingFields: ['taskId'], draftArgs: args }
        );
      }

      if (user.role === 'employee' && String(task.assignedTo) !== String(user.id)) {
        const err = new Error('Employees can only update progress on tasks assigned to themselves.');
        err.statusCode = 403;
        throw err;
      }

      const lower = String(promptText || '').toLowerCase();
      const updates = {};

      if (args.priority && VALID_TASK_PRIORITIES.includes(args.priority)) {
        updates.priority = args.priority;
      } else {
        const prioMatch = lower.match(/\bpriority\s+(?:to\s+)?(critical|high|medium|low)\b|\b(critical|high|medium|low)\s+priority\b/);
        const p = prioMatch?.[1] || prioMatch?.[2];
        if (p) {
          updates.priority = p;
        } else if (/\b(?:increase|raise|bump|escalate)\b.*\bpriority\b/.test(lower)) {
          const idx = VALID_TASK_PRIORITIES.indexOf(String(task.priority || 'medium').toLowerCase());
          updates.priority = VALID_TASK_PRIORITIES[Math.min(VALID_TASK_PRIORITIES.length - 1, Math.max(0, idx) + 1)];
        } else if (/\b(?:decrease|lower|reduce)\b.*\bpriority\b/.test(lower)) {
          const idx = VALID_TASK_PRIORITIES.indexOf(String(task.priority || 'medium').toLowerCase());
          updates.priority = VALID_TASK_PRIORITIES[Math.max(0, (idx === -1 ? 1 : idx) - 1)];
        }
      }

      if (args.progress !== undefined) {
        updates.progress = Math.max(0, Math.min(100, Number(args.progress)));
      } else {
        const progMatch = lower.match(/\b(\d{1,3})\s*%/);
        if (progMatch) updates.progress = Math.max(0, Math.min(100, Number(progMatch[1])));
      }

      if (args.deadline) {
        updates.deadline = args.deadline.includes('T') ? args.deadline : `${args.deadline}T17:00:00.000Z`;
      } else if (/\b(deadline|due\s+date|due|extend|push)\b/.test(lower)) {
        const d = resolveDateISO(promptText, { defaultOffsetDays: null });
        if (d.explicit && d.date) {
          updates.deadline = `${d.date}T17:00:00.000Z`;
        }
      }

      if (args.title) updates.title = String(args.title).trim();
      if (args.projectName) updates.projectName = String(args.projectName).trim();

      const noteMatch = String(promptText || '').match(
        /\b(?:add|append)\s+(?:a\s+)?(?:note|comment)\s+(?:to\s+.+?\s*)?(?:saying|that|:|-)\s*(.+)$/i
      ) || String(promptText || '').match(/\b(?:add|append)\s+(?:a\s+)?(?:note|comment)\s*:\s*(.+)$/i);
      const noteText = args.note ? String(args.note).trim() : noteMatch?.[1]?.trim();
      if (noteText) {
        updates.comments = [
          ...(Array.isArray(task.comments) ? task.comments : []),
          {
            id: Date.now(),
            authorId: String(user.id),
            authorName: user.name || 'Manager',
            text: noteText,
            createdAt: new Date().toISOString()
          }
        ];
      }

      if (user.role === 'employee') {
        const nonProgressKeys = Object.keys(updates).filter((k) => k !== 'progress');
        if (nonProgressKeys.length > 0) {
          const err = new Error('Employees can update task status or progress percentage, not priority or deadlines.');
          err.statusCode = 403;
          throw err;
        }
      }

      if (Object.keys(updates).length === 0) {
        throw new ClarificationError(
          `What field on task #${task.id} ("${task.title}") should I change? (e.g., priority to \`critical\`, progress to \`75%\`, or deadline to \`Friday\`)`,
          { toolName: 'update_task', missingFields: ['updates'], draftArgs: { taskId: String(task.id) } }
        );
      }

      const summaryParts = Object.entries(updates).map(([k, v]) =>
        k === 'deadline'
          ? `deadline -> ${String(v).slice(0, 10)}`
          : k === 'comments'
            ? `note added ("${v[v.length - 1]?.text || ''}")`
            : `${k} -> ${v}`
      );

      return {
        actionLabel: 'Update Task',
        summary: `Update task #${task.id} ("${task.title}"): ${summaryParts.join(', ')}.`,
        reasoning: `Matched task #${task.id} in authorized scope.`,
        warnings: [],
        args: { taskId: String(task.id), updates }
      };
    },
    async execute({ args, user }) {
      const existing = await taskService.getTaskById(String(args.taskId));
      if (user.role === 'employee') {
        if (String(existing.assignedTo) !== String(user.id)) {
          const err = new Error('Employees can only update tasks assigned to themselves.');
          err.statusCode = 403;
          throw err;
        }
      } else if (user.role === 'manager') {
        const data = await scopedContextService.loadScopedWorkspaceData(user);
        const allowed = new Set(data.tasks.map((t) => String(t.id)));
        if (!allowed.has(String(args.taskId))) {
          const err = new Error('You can only update tasks within your authorized team scope.');
          err.statusCode = 403;
          throw err;
        }
      }

      const updated = await taskService.updateTask(String(args.taskId), { ...args.updates }, user.id);
      const persisted = await dbService.findById('tasks', String(updated.id));
      if (!persisted) {
        throw new Error('Task update verification failed: persisted task record not found.');
      }
      return {
        recordType: 'task',
        recordId: persisted.id,
        verified: true,
        route: '/tasks',
        message: `Task #${persisted.id} ("${persisted.title}") updated successfully.`,
        record: persisted
      };
    }
  });

  registry.registerTool({
    name: 'delete_task',
    module: 'tasks',
    label: 'Delete Task',
    description: 'Permanently delete a task record.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'destructive',
    parameters: {
      type: 'object',
      properties: { taskId: { type: 'string' } },
      required: ['taskId']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const task =
        (args.taskId && data.tasks.find((t) => String(t.id) === String(args.taskId))) ||
        resolveTask(promptText, data.tasks, memoryContext);

      if (!task) {
        throw new ClarificationError(
          'Which task should be deleted? Please specify the exact task ID (e.g., `Delete task #12`).',
          { toolName: 'delete_task', missingFields: ['taskId'] }
        );
      }

      return {
        actionLabel: 'Delete Task',
        riskLevel: 'destructive',
        summary: `Permanently delete task #${task.id} ("${task.title}").`,
        reasoning: `Matched task #${task.id} in authorized scope.`,
        warnings: ['Destructive action: permanently deletes this task record.'],
        args: { taskId: String(task.id), taskTitle: task.title }
      };
    },
    async execute({ args, user }) {
      if (user.role === 'manager') {
        const data = await scopedContextService.loadScopedWorkspaceData(user);
        const allowed = new Set(data.tasks.map((t) => String(t.id)));
        if (!allowed.has(String(args.taskId))) {
          const err = new Error('You can only delete tasks within your authorized team scope.');
          err.statusCode = 403;
          throw err;
        }
      }
      await taskService.deleteTask(String(args.taskId), user.id);
      return {
        recordType: 'task',
        recordId: String(args.taskId),
        route: '/tasks',
        message: `Task #${args.taskId}${args.taskTitle ? ` ("${args.taskTitle}")` : ''} deleted permanently.`,
        record: { id: String(args.taskId), deleted: true }
      };
    }
  });

  registry.registerTool({
    name: 'breakdown_task',
    module: 'tasks',
    label: 'Break Down Task into Subtasks',
    description: 'Decompose a complex task or deliverable into estimated engineering/operations subtasks.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        estimatedHours: { type: 'number' }
      },
      required: ['title']
    },
    async prepare({ promptText, args, ClarificationError }) {
      const cleaned = String(args.title || promptText || '')
        .replace(/^(please\s+)?(break\s*down|decompose|split)\s+(the\s+)?(task\s*)?(to\s+|for\s+|:\s*)?/i, '')
        .trim();
      if (!cleaned || cleaned.length < 3) {
        throw new ClarificationError('What task or initiative would you like me to break down into subtasks?', {
          toolName: 'breakdown_task',
          missingFields: ['title']
        });
      }
      const hrsMatch = String(promptText || '').match(/\b(\d{1,3})\s*(?:hours?|hrs?)\b/i);
      return {
        actionLabel: 'Task Breakdown',
        summary: `Break down "${cleaned}"`,
        args: { title: cleaned, estimatedHours: Number(args.estimatedHours || hrsMatch?.[1] || 16) }
      };
    },
    async execute({ args, user }) {
      const breakdown = await intelligenceService.breakdownTask(args, user);
      const rows = (breakdown.subtasks || []).map(
        (s, i) => `| ${i + 1} | ${s.title} | ${s.estimatedHours}h | ${s.recommendedRole || 'Team Member'} |`
      );
      return {
        recordType: 'task_breakdown',
        route: '/tasks',
        message:
          `### Task Breakdown: **${args.title}**\n` +
          `Estimated Total Effort: **${breakdown.totalEstimatedHours || args.estimatedHours}h**\n\n` +
          `| # | Subtask | Effort | Suggested Role |\n|---|---|---|---|\n${rows.join('\n')}`,
        record: breakdown
      };
    }
  });

  registry.registerTool({
    name: 'recommend_task_assignee',
    module: 'tasks',
    label: 'Recommend Best Assignee',
    description: 'Recommend the best employee to take on a task based on live workload and skill match.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: { title: { type: 'string' }, department: { type: 'string' } }
    },
    async prepare({ promptText, args, data }) {
      const department = args.department || resolveDepartment(promptText, data);
      const title = String(args.title || promptText || '').trim();
      return {
        actionLabel: 'Assignee Recommendation',
        summary: `Recommend assignee for "${title}"`,
        args: { title, department }
      };
    },
    async execute({ args, user }) {
      const rec = await intelligenceService.recommendTaskAssignment(args, user);
      const best = rec.recommendedAssignee;
      if (!best) {
        return {
          recordType: 'recommendation',
          route: '/tasks',
          message: 'No eligible active employees were found in your scope for this recommendation.',
          record: rec
        };
      }
      const candidatesTable = (rec.candidates || [])
        .slice(0, 5)
        .map((c) => `| ${c.name} | ${c.department} | ${c.activeTasks ?? '—'} | ${c.fitScore ?? c.score ?? '—'} |`)
        .join('\n');
      return {
        recordType: 'recommendation',
        route: '/tasks',
        message:
          `### Recommended Assignee: **${best.name}**\n` +
          `- **Department / Position**: ${best.department} · ${best.position || 'Staff'}\n` +
          `- **Rationale**: ${rec.reasoning || 'Best combined skill alignment and available workload capacity.'}\n` +
          (candidatesTable ? `\n| Candidate | Department | Active Tasks | Fit Score |\n|---|---|---|---|\n${candidatesTable}` : ''),
        record: rec
      };
    }
  });

  registry.registerTool({
    name: 'run_task_risk_analysis',
    module: 'tasks',
    label: 'Run Task Delay Risk Scan',
    description: 'Run automated AI delay-risk evaluation across active workspace tasks.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Optional department name to focus delay-risk analysis' },
        includeCompleted: { type: 'boolean', description: 'Whether to include completed tasks in the summary' }
      }
    },
    async prepare() {
      return {
        actionLabel: 'Run Task Delay Risk Analysis',
        summary: 'Evaluate all active tasks for deadline delay risk and refresh risk indicators.',
        reasoning: 'Executes taskService.runAIAnalysis across active deliverables.',
        warnings: ['High-risk overdue tasks may emit automated delay risk alerts.'],
        args: {}
      };
    },
    async execute() {
      const res = await taskService.runAIAnalysis();
      return {
        recordType: 'task_analysis',
        route: '/priority-queue',
        message: `Task delay-risk scan completed (${res?.analyzedCount ?? res?.tasksAnalyzed ?? 'all active'} tasks evaluated).`,
        record: res
      };
    }
  });

  // ==================== TEAM TOOLS ====================
  registry.registerTool({
    name: 'create_team',
    module: 'teams',
    label: 'Create Team',
    description: 'Create a new operational or delivery team with selected members.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        memberIds: { type: 'array', items: { type: 'string' } }
      },
      required: ['name']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      let name = (args.name || '').trim();
      if (!name) {
        const quoted = String(promptText || '').match(/"([^"]{2,60})"/);
        if (quoted) {
          name = quoted[1].trim();
        } else {
          const m = String(promptText || '').match(
            /\b(?:create|form|add|start)\s+(?:a\s+)?(?:new\s+)?team\s+(?:called|named)?\s*([A-Za-z0-9][A-Za-z0-9\s&-]{2,45}?)(?:\s+(?:with|for|to|having)\b|$|[,.])/i
          );
          if (m) name = m[1].trim();
        }
      }

      if (!name) {
        throw new ClarificationError(
          'What should the new team be named? (e.g., `Create a team called Platform Reliability with Ananya Menon and Karthik Jain`)',
          { toolName: 'create_team', missingFields: ['name'] }
        );
      }

      const matchedEmps = Array.isArray(args.memberIds)
        ? data.employees.filter((e) => args.memberIds.map(String).includes(String(e.userId)))
        : resolveMultipleEmployees(promptText, data.employees, memoryContext);

      return {
        actionLabel: 'Create Team',
        summary: `Create team **"${name}"**${matchedEmps.length ? ` with members: ${matchedEmps.map((e) => e.name).join(', ')}` : ''}.`,
        reasoning: 'Prepared team creation via teamService.',
        warnings: [],
        args: {
          name,
          description: args.description || `Created via CentralOps AI Operator`,
          members: matchedEmps.map((e) => ({ userId: String(e.userId), role: 'member' }))
        }
      };
    },
    async execute({ args, user }) {
      const team = await teamService.createTeam(
        {
          name: args.name,
          description: args.description || '',
          members: args.members || []
        },
        user
      );
      return {
        recordType: 'team',
        recordId: team.id,
        route: '/teams',
        message: `Team **"${team.name}"** created with ${(team.members || []).length} member(s).`,
        record: team
      };
    }
  });

  registry.registerTool({
    name: 'add_team_member',
    module: 'teams',
    label: 'Add Member to Team',
    description: 'Add an existing employee to a team.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        teamName: { type: 'string' },
        userId: { type: 'string' },
        employeeName: { type: 'string' },
        role: { type: 'string' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const team =
        (args.teamId && data.teams.find((t) => String(t.id) === String(args.teamId))) ||
        resolveTeam(args.teamName || promptText, data.teams, memoryContext);
      if (!team) {
        const available = data.teams.map((t) => `"${t.name}"`).join(', ') || 'none';
        throw new ClarificationError(
          `Which team should I add the member to? Available teams in your scope: ${available}.`,
          { toolName: 'add_team_member', missingFields: ['teamId'], draftArgs: args }
        );
      }

      const empRes = resolveEmployee(args.employeeName || promptText, data.employees, memoryContext);
      const emp =
        (args.userId && data.employees.find((e) => String(e.userId) === String(args.userId))) ||
        empRes.employee;

      if (!emp) {
        throw new ClarificationError(
          `Which employee should be added to **${team.name}**?`,
          { toolName: 'add_team_member', missingFields: ['userId'], draftArgs: { teamId: team.id, teamName: team.name } }
        );
      }

      return {
        actionLabel: 'Add Team Member',
        summary: `Add **${emp.name}** to team **${team.name}**.`,
        reasoning: `Matched team "${team.name}" and employee "${emp.name}".`,
        warnings: [],
        args: {
          teamId: String(team.id),
          teamName: team.name,
          userId: String(emp.userId),
          employeeName: emp.name,
          role: args.role || 'member'
        }
      };
    },
    async execute({ args, user }) {
      const team = await teamService.addTeamMember(
        String(args.teamId),
        { userId: String(args.userId), role: args.role || 'member' },
        user
      );
      return {
        recordType: 'team',
        recordId: team.id,
        route: '/teams',
        message: `Added **${args.employeeName || args.userId}** to team **${team.name}**.`,
        record: team
      };
    }
  });

  registry.registerTool({
    name: 'remove_team_member',
    module: 'teams',
    label: 'Remove Member from Team',
    description: 'Remove a member from an existing team.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        teamId: { type: 'string', description: 'ID of the team' },
        teamName: { type: 'string', description: 'Name of the team' },
        userId: { type: 'string', description: 'User ID of the employee to remove' },
        employeeName: { type: 'string', description: 'Name of the employee to remove' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const team =
        (args.teamId && data.teams.find((t) => String(t.id) === String(args.teamId))) ||
        resolveTeam(args.teamName || promptText, data.teams, memoryContext);
      if (!team) {
        throw new ClarificationError('Which team should the member be removed from?', {
          toolName: 'remove_team_member',
          missingFields: ['teamId']
        });
      }
      const empRes = resolveEmployee(args.employeeName || promptText, data.employees, memoryContext);
      const emp =
        (args.userId && data.employees.find((e) => String(e.userId) === String(args.userId))) ||
        empRes.employee;
      if (!emp) {
        throw new ClarificationError(`Which member should be removed from **${team.name}**?`, {
          toolName: 'remove_team_member',
          missingFields: ['userId'],
          draftArgs: { teamId: team.id, teamName: team.name }
        });
      }

      return {
        actionLabel: 'Remove Team Member',
        summary: `Remove **${emp.name}** from team **${team.name}**.`,
        reasoning: `Matched member ${emp.name} on team ${team.name}.`,
        warnings: [],
        args: { teamId: String(team.id), teamName: team.name, userId: String(emp.userId), employeeName: emp.name }
      };
    },
    async execute({ args, user }) {
      const team = await teamService.removeTeamMember(String(args.teamId), String(args.userId), user);
      return {
        recordType: 'team',
        recordId: team.id,
        route: '/teams',
        message: `Removed **${args.employeeName || args.userId}** from team **${team.name}**.`,
        record: team
      };
    }
  });

  registry.registerTool({
    name: 'delete_team',
    module: 'teams',
    label: 'Delete Team',
    description: 'Delete a team record.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'destructive',
    parameters: {
      type: 'object',
      properties: {
        teamId: { type: 'string', description: 'ID of the team to delete' },
        teamName: { type: 'string', description: 'Name of the team to delete' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const team =
        (args.teamId && data.teams.find((t) => String(t.id) === String(args.teamId))) ||
        resolveTeam(args.teamName || promptText, data.teams, memoryContext);
      if (!team) {
        throw new ClarificationError('Which team should be deleted? Please specify the exact team name.', {
          toolName: 'delete_team',
          missingFields: ['teamId']
        });
      }
      return {
        actionLabel: 'Delete Team',
        riskLevel: 'destructive',
        summary: `Permanently delete team **"${team.name}"** (${(team.members || []).length} member(s)).`,
        reasoning: `Matched team "${team.name}" in authorized scope.`,
        warnings: ['Destructive action: removes the team grouping permanently.'],
        args: { teamId: String(team.id), teamName: team.name }
      };
    },
    async execute({ args, user }) {
      await teamService.deleteTeam(String(args.teamId), user);
      return {
        recordType: 'team',
        recordId: String(args.teamId),
        route: '/teams',
        message: `Team **"${args.teamName || args.teamId}"** deleted.`,
        record: { id: args.teamId, deleted: true }
      };
    }
  });
}

module.exports = {
  registerWorkforceAndTaskTools,
  resolveAssigneeFromPromptOrArgs,
  VALID_TASK_STATUSES,
  VALID_TASK_PRIORITIES
};
