const employeeService = require('../../employeeService');
const taskService = require('../../taskService');
const teamService = require('../../teamService');
const notificationService = require('../../notificationService');
const alertService = require('../../alertService');
const scopedContextService = require('../scopedContextService');
const intelligenceService = require('../intelligenceService');
const aiService = require('../../aiService');
const {
  resolveDepartment,
  resolveProject,
  resolveEmployee,
  resolveTask,
  resolveTeam
} = require('../nlEntityResolver');

function isTaskActive(t) {
  return t.status !== 'completed' && t.status !== 'cancelled';
}

function isTaskOverdue(t, now = Date.now()) {
  if (!isTaskActive(t)) return false;
  if (t.status === 'overdue') return true;
  return Boolean(t.deadline && new Date(t.deadline).getTime() < now);
}

function registerWorkforceTaskExtendedTools(registry) {
  // ==================== EMPLOYEE SEARCH, STATS, PERFORMANCE & INACTIVE ====================
  registry.registerTool({
    name: 'search_employees',
    module: 'employees',
    label: 'Search & Filter Employees',
    description: 'Search employees in authorized scope by skill, status (active/leave/inactive), department, or role.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['active', 'leave', 'inactive'] },
        department: { type: 'string' },
        skill: { type: 'string' },
        query: { type: 'string' },
        hasPendingTasks: { type: 'boolean' },
        hasIncompleteWork: { type: 'boolean' },
        offset: { type: 'number' },
        limit: { type: 'number' }
      }
    },
    async prepare({ promptText, args, data }) {
      const lower = String(promptText || '').toLowerCase();
      const status =
        args.status ||
        (/\bon\s+leave\b/.test(lower)
          ? 'leave'
          : /\binactive\b/.test(lower)
            ? 'inactive'
            : /\bactive\b/.test(lower)
              ? 'active'
              : null);
      const department = args.department || resolveDepartment(promptText, data);
      let skill = args.skill || '';
      if (!skill) {
        const sm = String(promptText || '').match(/\b(?:with\s+skill(?:s)?|skilled\s+in|who\s+know)\s+([A-Za-z0-9.+/#&\s-]{2,40})/i);
        if (sm) skill = sm[1].trim();
      }
      const hasPendingTasks =
        args.hasPendingTasks !== undefined
          ? Boolean(args.hasPendingTasks)
          : /\b(pending\s+tasks?|uncompleted\s+tasks?|open\s+tasks?)\b/.test(lower);
      const hasIncompleteWork =
        args.hasIncompleteWork !== undefined
          ? Boolean(args.hasIncompleteWork)
          : /\b(haven't\s+completed|have\s+not\s+completed|incomplete\s+(?:work|tasks?)|unfinished\s+(?:work|tasks?))\b/.test(lower);
      return {
        actionLabel: 'Search Employees',
        summary: 'Search employees in authorized scope',
        args: {
          status,
          department,
          skill,
          query: args.query || '',
          hasPendingTasks,
          hasIncompleteWork,
          offset: Number(args.offset) || 0,
          limit: Number(args.limit) || 15
        }
      };
    },
    async execute({ args, user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      let pool = args.status === 'inactive' && user.role === 'admin'
        ? await employeeService.getAllEmployees({ status: 'inactive' })
        : [...(scoped.allEmployees || scoped.employees || [])];

      pool = pool.map((e) => scopedContextService.sanitizeEmployee(e));

      if (args.status) {
        pool = pool.filter((e) => String(e.status).toLowerCase() === String(args.status).toLowerCase());
      }
      if (args.department) {
        pool = pool.filter((e) => String(e.department).toLowerCase() === String(args.department).toLowerCase());
      }
      if (args.skill) {
        const sk = String(args.skill).toLowerCase();
        pool = pool.filter((e) =>
          (e.skills || []).some((s) => String(s).toLowerCase().includes(sk)) ||
          String(e.position || '').toLowerCase().includes(sk)
        );
      }
      if (args.query) {
        const q = String(args.query).toLowerCase();
        pool = pool.filter((e) =>
          `${e.name} ${e.email} ${e.position} ${e.department} ${(e.skills || []).join(' ')}`.toLowerCase().includes(q)
        );
      }

      const tasks = scoped.tasks || [];
      if (args.hasPendingTasks || args.hasIncompleteWork) {
        pool = pool.filter((e) => {
          const empTasks = tasks.filter((t) => String(t.assignedTo) === String(e.userId));
          if (args.hasPendingTasks) {
            return empTasks.some((t) => t.status === 'pending' || isTaskActive(t));
          }
          return empTasks.some((t) => isTaskActive(t));
        });
      }

      if (pool.length === 0) {
        return {
          recordType: 'employees',
          route: '/employees',
          message: 'No employees matched your search criteria in your authorized scope.',
          record: []
        };
      }

      const offset = Math.max(0, Number(args.offset) || 0);
      const limit = Math.max(1, Math.min(50, Number(args.limit) || 15));
      const slice = pool.slice(offset, offset + limit);

      const rows = slice
        .map((e) => {
          const openCount = tasks.filter((t) => String(t.assignedTo) === String(e.userId) && isTaskActive(t)).length;
          return `| ${e.name} | ${e.department} | ${e.position} | ${e.status} | ${openCount} open | ${(e.skills || []).slice(0, 3).join(', ') || '—'} |`;
        })
        .join('\n');

      return {
        recordType: 'employees',
        route: '/employees',
        totalCount: pool.length,
        offset,
        limit,
        message:
          `### Matching Employees (${pool.length}${offset > 0 ? `, showing ${offset + 1}–${offset + slice.length}` : ''})\n\n` +
          `| Name | Department | Position | Status | Active Tasks | Skills |\n|---|---|---|---|---|---|\n${rows}`,
        record: pool
      };
    }
  });

  registry.registerTool({
    name: 'get_employee_stats',
    module: 'employees',
    label: 'Workforce Statistics Breakdown',
    description: 'Retrieve headcount breakdown by status, department, and role in authorized scope.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Optional department name to filter workforce statistics' },
        includeInactive: { type: 'boolean', description: 'Whether to include inactive employees in the breakdown' }
      }
    },
    async execute({ user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const emps = scoped.allEmployees || scoped.employees || [];
      const active = emps.filter((e) => e.status === 'active').length;
      const leave = emps.filter((e) => e.status === 'leave').length;
      const inactive = emps.filter((e) => e.status === 'inactive').length;
      const byDept = {};
      for (const e of emps) {
        if (e.status === 'inactive') continue;
        byDept[e.department || 'General'] = (byDept[e.department || 'General'] || 0) + 1;
      }
      const rows = Object.entries(byDept)
        .map(([d, c]) => `| ${d} | ${c} |`)
        .join('\n');
      return {
        recordType: 'employee_stats',
        route: '/employees',
        message:
          `### Workforce Statistics (${scoped.scope} scope)\n` +
          `- **Total**: ${emps.length} · **Active**: ${active} · **On Leave**: ${leave} · **Inactive**: ${inactive}\n\n` +
          `| Department | Headcount |\n|---|---|\n${rows}`,
        record: { total: emps.length, active, leave, inactive, byDepartment: byDept }
      };
    }
  });

  registry.registerTool({
    name: 'get_employee_performance',
    module: 'employees',
    label: 'View Employee Performance',
    description: 'Inspect real task completion rate, overdue count, workload, and rating for an employee.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: { employeeId: { type: 'string' }, employeeName: { type: 'string' } }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const res = resolveEmployee(args.employeeName || promptText, data.allEmployees || data.employees, memoryContext);
      const target =
        (args.employeeId && (data.allEmployees || data.employees).find((e) => String(e.id) === String(args.employeeId) || String(e.userId) === String(args.employeeId))) ||
        res.employee;
      if (!target) {
        throw new ClarificationError('Which employee’s performance would you like to view?', {
          toolName: 'get_employee_performance',
          missingFields: ['employee']
        });
      }
      return {
        actionLabel: 'Employee Performance',
        summary: `Inspect performance for ${target.name}`,
        args: { userId: String(target.userId), employeeId: String(target.id), name: target.name }
      };
    },
    async execute({ args, user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const emp = (scoped.allEmployees || scoped.employees).find(
        (e) => String(e.userId) === String(args.userId) || String(e.id) === String(args.employeeId)
      );
      if (!emp) {
        const err = new Error('Employee not found in your authorized scope.');
        err.statusCode = 403;
        throw err;
      }
      const empTasks = (scoped.tasks || []).filter((t) => String(t.assignedTo) === String(emp.userId));
      const completed = empTasks.filter((t) => t.status === 'completed').length;
      const active = empTasks.filter(isTaskActive);
      const overdue = active.filter((t) => isTaskOverdue(t)).length;
      const estHours = active.reduce((s, t) => s + (Number(t.estimatedHours) || 0), 0);
      const rate = empTasks.length > 0 ? Math.round((completed / empTasks.length) * 100) : 0;
      return {
        recordType: 'employee',
        recordId: String(emp.userId),
        route: '/employees',
        message:
          `### Performance Overview: **${emp.name}** (${emp.position} · ${emp.department})\n` +
          `- **Performance Rating**: ${emp.performance?.rating ?? 'N/A'}/5\n` +
          `- **Task Completion Rate**: **${rate}%** (${completed}/${empTasks.length} completed)\n` +
          `- **Active Tasks**: ${active.length} (${estHours} est. hours) · **Overdue**: ${overdue}\n` +
          `- **Status**: ${emp.status}`,
        record: { ...scopedContextService.sanitizeEmployee(emp), metrics: { total: empTasks.length, completed, active: active.length, overdue, completionRate: rate, estHours } }
      };
    }
  });

  registry.registerTool({
    name: 'find_inactive_employees',
    module: 'employees',
    label: 'Find Inactive / On-Leave Employees',
    description: 'Identify employees marked inactive or currently on leave in your authorized scope.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['inactive', 'leave', 'all'], description: 'Filter by inactive, leave, or both' },
        department: { type: 'string', description: 'Optional department name filter' }
      }
    },
    async execute({ user }) {
      const all = await employeeService.getAllEmployees({});
      let pool = all.map((e) => scopedContextService.sanitizeEmployee(e));
      if (user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(user);
        const depts = new Set((scoped.departments || []).map((d) => d.name));
        pool = pool.filter((e) => String(e.managerId) === String(user.id) || depts.has(e.department));
      }
      const inactiveOrLeave = pool.filter((e) => e.status === 'inactive' || e.status === 'leave');
      if (inactiveOrLeave.length === 0) {
        return {
          recordType: 'employees',
          route: '/employees',
          message: 'All employees in your authorized scope are currently marked **active** (0 inactive or on leave).',
          record: []
        };
      }
      const rows = inactiveOrLeave
        .map((e) => `| ${e.name} | ${e.department} | ${e.position} | ${e.status.toUpperCase()} |`)
        .join('\n');
      return {
        recordType: 'employees',
        route: '/employees',
        message:
          `### Inactive & On-Leave Employees (${inactiveOrLeave.length})\n\n` +
          `| Name | Department | Position | Status |\n|---|---|---|---|\n${rows}`,
        record: inactiveOrLeave
      };
    }
  });

  registry.registerTool({
    name: 'compare_workloads_and_capacity',
    module: 'employees',
    label: 'Compare Employee Workloads & Capacity',
    description: 'Compare active task loads across employees, identify overloaded staff, and recommend who has capacity for new work.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Optional department name to scope the workload comparison (e.g. Engineering)' },
        overloadedOnly: { type: 'boolean', description: 'If true, focus on overloaded employees' },
        includeCapacityRecommendations: { type: 'boolean', description: 'Whether to highlight employees with available bandwidth' }
      }
    },
    async execute({ user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const workload = aiService.evaluateWorkload(scoped.employees, scoped.tasks, user.role);
      const byAsc = [...workload.members].sort((a, b) => a.activeTasks - b.activeTasks || a.estimatedHours - b.estimatedHours);
      const availableList = byAsc.filter((m) => m.loadStatus === 'available' || m.activeTasks <= 2);
      const rows = workload.members
        .slice(0, 12)
        .map((m) => `| ${m.name} | ${m.department} | ${m.activeTasks} | ${m.estimatedHours}h | ${m.loadStatus} |`)
        .join('\n');
      return {
        recordType: 'employees',
        route: '/analytics',
        message:
          `### Workload & Capacity Analysis (${scoped.scope} scope)\n` +
          `- **Overloaded**: ${workload.overloadedCount} · **High Load**: ${workload.highLoadCount} · **Available Capacity**: ${availableList.length}\n` +
          (availableList.length > 0
            ? `- **Most Capacity**: ${availableList.slice(0, 3).map((a) => `**${a.name}** (${a.activeTasks} active, ${a.estimatedHours}h)`).join(', ')}\n\n`
            : '\n') +
          `| Employee | Department | Active Tasks | Est. Hours | Status |\n|---|---|---|---|---|\n${rows}`,
        record: workload
      };
    }
  });

  // ==================== TASK SEARCH, DETAILS, SUBTASKS, ESCALATION & REBALANCING ====================
  registry.registerTool({
    name: 'search_tasks',
    module: 'tasks',
    label: 'Search & Filter Tasks',
    description: 'Search tasks by assignee, status (overdue/blocked/pending/in-progress/completed), priority, project, or department.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        assigneeId: { type: 'string' },
        status: { type: 'string' },
        priority: { type: 'string' },
        projectName: { type: 'string' },
        department: { type: 'string' },
        overdueOnly: { type: 'boolean' },
        staleDays: { type: 'number' },
        offset: { type: 'number' },
        limit: { type: 'number' }
      }
    },
    async prepare({ promptText, args, data, memoryContext }) {
      const lower = String(promptText || '').toLowerCase();
      const empMatch = resolveEmployee(promptText, data.employees, memoryContext);
      const hasPronounRef = /\b(she|he|her|his|they|their)\b/.test(lower);
      const assigneeId =
        args.assigneeId ||
        empMatch.employee?.userId ||
        (hasPronounRef && memoryContext?.lastEmployeeIds?.[0] ? String(memoryContext.lastEmployeeIds[0]) : null);
      const overdueOnly = args.overdueOnly !== undefined ? Boolean(args.overdueOnly) : /\b(overdue|late|delayed)\b/.test(lower);
      const status =
        args.status ||
        (/\bblocked\b/.test(lower)
          ? 'blocked'
          : /\bin[- ]?progress\b/.test(lower)
            ? 'in-progress'
            : /\bin[- ]?review\b/.test(lower)
              ? 'in-review'
              : /\bpending\b/.test(lower)
                ? 'pending'
                : /\bcompleted\b/.test(lower)
                  ? 'completed'
                  : null);
      const prioMatch = lower.match(/\b(critical|high|medium|low)\b/);
      const priority = args.priority || (prioMatch ? prioMatch[1] : null);
      const projectName = args.projectName || resolveProject(promptText, data);
      const department = args.department || resolveDepartment(promptText, data);

      let staleDays = args.staleDays !== undefined ? Number(args.staleDays) : null;
      if (staleDays === null) {
        const wordNums = { seven: 7, five: 5, three: 3, ten: 10, fourteen: 14, thirty: 30 };
        const staleMatch = lower.match(/\b(?:not\s+(?:been\s+)?updated|stale|untouched|no\s+updates?)\b.*?\b(\d+|seven|five|three|ten|fourteen|thirty)\s+days?\b/);
        if (staleMatch) {
          staleDays = wordNums[staleMatch[1]] || Number(staleMatch[1]);
        }
      }

      return {
        actionLabel: 'Search Tasks',
        summary: 'Search tasks in authorized scope',
        args: {
          assigneeId,
          status,
          priority,
          projectName,
          department,
          overdueOnly,
          staleDays,
          offset: Number(args.offset) || 0,
          limit: Number(args.limit) || 15
        }
      };
    },
    async execute({ args, user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const now = Date.now();
      let list = [...(scoped.tasks || [])];

      if (args.assigneeId) {
        list = list.filter((t) => String(t.assignedTo) === String(args.assigneeId));
      }
      if (args.department) {
        const deptEmpIds = new Set(
          (scoped.employees || [])
            .filter((e) => String(e.department).toLowerCase() === String(args.department).toLowerCase())
            .map((e) => String(e.userId))
        );
        list = list.filter((t) => deptEmpIds.has(String(t.assignedTo)));
      }
      if (args.projectName) {
        list = list.filter((t) => String(t.projectName || '').toLowerCase() === String(args.projectName).toLowerCase());
      }
      if (args.priority) {
        list = list.filter((t) => String(t.priority).toLowerCase() === String(args.priority).toLowerCase());
      }
      if (args.status) {
        list = list.filter((t) => String(t.status).toLowerCase() === String(args.status).toLowerCase());
      }
      if (args.overdueOnly) {
        list = list.filter((t) => isTaskOverdue(t, now));
      }
      if (args.staleDays && Number(args.staleDays) > 0) {
        const cutoff = now - Number(args.staleDays) * 24 * 3600 * 1000;
        list = list.filter((t) => {
          const ts = new Date(t.updatedAt || t.createdAt || 0).getTime();
          return Number.isFinite(ts) && ts < cutoff && isTaskActive(t);
        });
      }

      if (list.length === 0) {
        return {
          recordType: 'tasks',
          route: '/tasks',
          message: 'No tasks matched your filter criteria in your authorized scope.',
          record: []
        };
      }

      const offset = Math.max(0, Number(args.offset) || 0);
      const limit = Math.max(1, Math.min(50, Number(args.limit) || 15));
      const slice = list.slice(offset, offset + limit);

      const rows = slice
        .map(
          (t) =>
            `| #${t.id} | ${t.title} | ${scoped.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned'} | ${t.priority} | ${t.status} | ${t.deadline ? String(t.deadline).slice(0, 10) : '—'} |`
        )
        .join('\n');

      return {
        recordType: 'tasks',
        route: '/tasks',
        totalCount: list.length,
        offset,
        limit,
        message:
          `### Matching Tasks (${list.length} total${offset > 0 ? `, showing ${offset + 1}–${offset + slice.length}` : ''})\n\n` +
          `| ID | Task | Assignee | Priority | Status | Deadline |\n|---|---|---|---|---|---|\n${rows}`,
        record: list
      };
    }
  });

  registry.registerTool({
    name: 'get_task_details',
    module: 'tasks',
    label: 'Inspect Task Details & Delay Risk',
    description: 'Inspect full details, delay-risk factors, and dependency blockers for a specific task.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'ID of the task to inspect' },
        title: { type: 'string', description: 'Optional task title or keyword to resolve the task if ID is unknown' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const task =
        (args.taskId && data.tasks.find((t) => String(t.id) === String(args.taskId))) ||
        resolveTask(promptText, data.tasks, memoryContext);
      if (!task) {
        throw new ClarificationError('Which task ID or title would you like to inspect?', {
          toolName: 'get_task_details',
          missingFields: ['taskId']
        });
      }
      return {
        actionLabel: 'Inspect Task Details',
        summary: `Inspect task #${task.id}`,
        args: { taskId: String(task.id) }
      };
    },
    async execute({ args, user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const task = scoped.tasks.find((t) => String(t.id) === String(args.taskId));
      if (!task) {
        const err = new Error('Task not found in your authorized scope.');
        err.statusCode = 403;
        throw err;
      }
      const risk = taskService.evaluateTaskDelayRisk(task);
      const assignee = scoped.employeeNameByUserId.get(String(task.assignedTo)) || 'Unassigned';
      return {
        recordType: 'task',
        recordId: String(task.id),
        route: '/tasks',
        message:
          `### Task #${task.id}: **${task.title}**\n` +
          `- **Assignee**: ${assignee} · **Project**: ${task.projectName || 'General'}\n` +
          `- **Status**: ${task.status} · **Priority**: ${task.priority} · **Progress**: ${task.progress || 0}%\n` +
          `- **Deadline**: ${task.deadline ? String(task.deadline).slice(0, 10) : '—'}\n` +
          `- **Delay Risk**: **${risk.delayRisk.toUpperCase()}** (Score: ${risk.score}/100)\n` +
          `- **Factors**: ${risk.factors.join('; ')}`,
        record: { ...task, risk }
      };
    }
  });

  registry.registerTool({
    name: 'find_most_urgent_task',
    module: 'tasks',
    label: 'Find Most Urgent Task',
    description: 'Identify the single most urgent task from the current conversation list or active tasks based on priority, overdue status, and deadline.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        candidateTaskIds: { type: 'array', items: { type: 'string' }, description: 'Optional list of task IDs to rank for urgency' },
        department: { type: 'string', description: 'Optional department filter' }
      }
    },
    async prepare({ args, memoryContext }) {
      return {
        actionLabel: 'Identify Most Urgent Task',
        summary: 'Rank active or previously listed tasks by urgency',
        args: {
          candidateTaskIds: Array.isArray(args.candidateTaskIds)
            ? args.candidateTaskIds
            : memoryContext?.lastTaskIds || []
        }
      };
    },
    async execute({ args, user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const candidateSet = new Set((args.candidateTaskIds || []).map(String));
      let pool = scoped.tasks.filter((t) => !['completed', 'cancelled'].includes(t.status));
      if (candidateSet.size > 0) {
        const fromContext = pool.filter((t) => candidateSet.has(String(t.id)));
        if (fromContext.length > 0) pool = fromContext;
      }
      if (pool.length === 0) {
        return {
          recordType: 'task',
          route: '/tasks',
          message: 'There are no active or pending tasks in your authorized scope.',
          record: null
        };
      }
      const prioScore = { critical: 400, high: 300, medium: 200, low: 100 };
      const ranked = [...pool].sort((a, b) => {
        const riskA = taskService.evaluateTaskDelayRisk(a).score;
        const riskB = taskService.evaluateTaskDelayRisk(b).score;
        const scoreA = (prioScore[a.priority] || 100) + riskA;
        const scoreB = (prioScore[b.priority] || 100) + riskB;
        if (scoreB !== scoreA) return scoreB - scoreA;
        return new Date(a.deadline || '9999-12-31') - new Date(b.deadline || '9999-12-31');
      });
      const top = ranked[0];
      const assignee = scoped.employeeNameByUserId.get(String(top.assignedTo)) || 'Unassigned';
      return {
        recordType: 'task',
        recordId: String(top.id),
        route: '/tasks',
        message: `The most urgent task is **#${top.id}: ${top.title}** (${top.priority} priority, status: ${top.status}, due ${top.deadline ? String(top.deadline).slice(0, 10) : '—'}), currently assigned to **${assignee}**.`,
        record: top
      };
    }
  });

  registry.registerTool({
    name: 'create_subtasks_from_breakdown',
    module: 'tasks',
    label: 'Create Subtasks from Breakdown',
    description: 'Break down a parent task/deliverable and create the subtasks in CentralOps.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        parentTaskId: { type: 'string', description: 'Optional parent task ID' },
        title: { type: 'string', description: 'Title of the parent task or deliverable to break down' },
        parentTitle: { type: 'string', description: 'Resolved parent task title' },
        subtasks: {
          type: 'array',
          description: 'Optional list of explicit subtasks to create',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Subtask title' },
              description: { type: 'string', description: 'Subtask description' },
              priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
              assignedTo: { type: 'string', description: 'Optional assignee user ID' }
            }
          }
        }
      }
    },
    async prepare({ promptText, args, user, data, memoryContext, ClarificationError }) {
      const parent = resolveTask(promptText, data.tasks, memoryContext);
      const title = String(args.title || parent?.title || promptText || '')
        .replace(/^(please\s+)?(create|generate)\s+subtasks?\s+(for|from)\s+/i, '')
        .trim();
      if (!title || title.length < 3) {
        throw new ClarificationError('Which task or deliverable should I generate subtasks for?', {
          toolName: 'create_subtasks_from_breakdown',
          missingFields: ['title']
        });
      }
      const breakdown = await intelligenceService.breakdownTask(
        {
          title,
          description: parent?.description || '',
          deadline: parent?.deadline || '',
          estimatedHours: parent?.estimatedHours || 16
        },
        user
      );
      const defaultAssignee = parent?.assignedTo || data.employees[0]?.userId || user.id;
      const subtasks = (breakdown.subtasks || []).slice(0, 5).map((st) => ({
        title: st.title,
        description: st.description,
        projectName: parent?.projectName || 'Operations',
        assignedTo: String(defaultAssignee),
        priority: parent?.priority || 'medium',
        deadline: `${st.suggestedDeadline}T17:00:00.000Z`,
        estimatedHours: st.estimatedHours || 4
      }));
      return {
        actionLabel: 'Create Subtasks',
        isBulk: subtasks.length > 1,
        affectedCount: subtasks.length,
        summary: `Create ${subtasks.length} subtask(s) for **"${title}"** assigned to ${data.employeeNameByUserId.get(String(defaultAssignee)) || 'team member'}.`,
        reasoning: 'Generated structured subtask breakdown via IntelligenceService.',
        warnings: [`Bulk operation: creates ${subtasks.length} task records.`],
        args: { parentTitle: title, subtasks }
      };
    },
    async execute({ args, user }) {
      const created = [];
      for (const st of args.subtasks || []) {
        const task = await taskService.createTask(st, user.id);
        created.push(task);
      }
      return {
        recordType: 'tasks',
        recordId: created[0]?.id || null,
        route: '/tasks',
        message: `Created **${created.length} subtask(s)** for "${args.parentTitle}".`,
        record: created
      };
    }
  });

  registry.registerTool({
    name: 'apply_priority_recommendations',
    module: 'tasks',
    label: 'Apply AI Priority Recommendations',
    description: 'Synchronize task priorities with AI Priority Queue urgency recommendations.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        updates: {
          type: 'array',
          description: 'Optional explicit list of task priority updates',
          items: {
            type: 'object',
            properties: {
              taskId: { type: 'string', description: 'Task ID' },
              priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] }
            }
          }
        },
        department: { type: 'string', description: 'Optional department scope' }
      }
    },
    async prepare({ user, data }) {
      const pq = await intelligenceService.getPriorityQueue(user, data);
      const mismatched = (pq.queue || []).filter((q) => q.priorityMismatch);
      if (mismatched.length === 0) {
        const err = new Error('All active tasks in your scope already match AI Priority Queue recommendations.');
        err.statusCode = 400;
        throw err;
      }
      const updates = mismatched.slice(0, 10).map((q) => ({
        taskId: String(q.id),
        title: q.title,
        from: q.currentPriority,
        to: q.recommendedPriority
      }));
      return {
        actionLabel: 'Apply Priority Recommendations',
        isBulk: updates.length > 1,
        affectedCount: updates.length,
        summary: `Update priorities on ${updates.length} task(s) to match AI Priority Queue scores.`,
        reasoning: 'Aligned priorities with urgency scores and deadline proximity.',
        warnings: updates.length > 1 ? [`Bulk update affecting ${updates.length} tasks.`] : [],
        args: { updates }
      };
    },
    async execute({ args, user }) {
      const updated = [];
      for (const item of args.updates || []) {
        const task = await taskService.updateTask(item.taskId, { priority: item.to }, user.id);
        updated.push(task);
      }
      return {
        recordType: 'tasks',
        recordId: updated[0]?.id || null,
        route: '/priority-queue',
        message: `Applied AI priority updates to **${updated.length} task(s)**.`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'escalate_delayed_tasks',
    module: 'tasks',
    label: 'Escalate Delayed / Overdue Tasks',
    description: 'Escalate overdue or critically delayed tasks to high/critical priority and alert owners & managers.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Optional department name to filter delayed tasks' },
        targets: {
          type: 'array',
          description: 'Optional explicit task IDs to escalate',
          items: { type: 'string' }
        }
      }
    },
    async prepare({ promptText, user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const now = Date.now();
      const dept = resolveDepartment(promptText, scoped);
      let overdue = scoped.tasks.filter((t) => isTaskOverdue(t, now));
      if (dept) {
        const deptEmpIds = new Set(
          scoped.employees.filter((e) => e.department === dept).map((e) => String(e.userId))
        );
        overdue = overdue.filter((t) => deptEmpIds.has(String(t.assignedTo)));
      }
      if (overdue.length === 0) {
        const err = new Error('No overdue active tasks were found to escalate in your scope.');
        err.statusCode = 400;
        throw err;
      }
      const targets = overdue.slice(0, 12).map((t) => ({
        taskId: String(t.id),
        title: t.title,
        assignedTo: String(t.assignedTo),
        assigneeName: scoped.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned',
        currentPriority: t.priority
      }));
      return {
        actionLabel: 'Escalate Delayed Tasks',
        isBulk: targets.length > 1,
        affectedCount: targets.length,
        summary: `Escalate **${targets.length} overdue task(s)** (upgrade priority to critical/high, notify owners, and log escalation alert).`,
        reasoning: `Identified ${targets.length} overdue active task(s) in ${scoped.scope} scope.`,
        warnings: targets.length > 1 ? [`Bulk escalation affecting ${targets.length} task(s) and their assignees.`] : [],
        args: { targets }
      };
    },
    async execute({ args, user }) {
      const escalated = [];
      for (const item of args.targets || []) {
        const nextPriority = item.currentPriority === 'critical' ? 'critical' : 'high';
        const updated = await taskService.updateTask(
          item.taskId,
          { priority: nextPriority, status: 'overdue' },
          user.id
        );
        if (item.assignedTo) {
          await notificationService.createNotification(item.assignedTo, {
            type: 'warning',
            category: 'task',
            priority: 'high',
            title: 'Overdue Task Escalated',
            message: `Task #${item.taskId} ("${item.title}") was escalated due to missed deadline.`
          });
        }
        escalated.push(updated);
      }
      await alertService.createAlert({
        type: 'TASK_DELAY_RISK',
        severity: 'high',
        title: `Escalated ${escalated.length} Delayed Task(s)`,
        message: `Tasks escalated by ${user.name}: ${escalated.map((t) => `#${t.id} ${t.title}`).slice(0, 5).join('; ')}`,
        createdBy: user.id,
        createdByName: user.name,
        createdByRole: user.role
      });
      return {
        recordType: 'tasks',
        recordId: escalated[0]?.id || null,
        route: '/priority-queue',
        message: `Escalated **${escalated.length} overdue task(s)**, notified assignees, and created an escalation alert.`,
        record: escalated
      };
    }
  });

  registry.registerTool({
    name: 'remind_task_owners',
    module: 'tasks',
    label: 'Remind Overdue / High-Priority Task Owners',
    description: 'Send targeted reminders to owners of overdue or high-priority tasks in your authorized scope.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Optional department filter' },
        reminders: {
          type: 'array',
          description: 'Optional explicit reminder targets',
          items: {
            type: 'object',
            properties: {
              taskId: { type: 'string' },
              userId: { type: 'string' }
            }
          }
        }
      }
    },
    async prepare({ promptText, user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const lower = String(promptText || '').toLowerCase();
      const now = Date.now();
      const highOnly = /\b(high[- ]priority|critical)\b/.test(lower);
      let targets = scoped.tasks.filter((t) => isTaskOverdue(t, now));
      if (highOnly) {
        targets = targets.filter((t) => t.priority === 'high' || t.priority === 'critical');
      }
      targets = targets.filter((t) => t.assignedTo);
      if (targets.length === 0) {
        const err = new Error('No matching overdue tasks with assigned owners were found in your scope.');
        err.statusCode = 400;
        throw err;
      }
      const reminders = targets.map((t) => ({
        taskId: String(t.id),
        title: t.title,
        priority: t.priority,
        userId: String(t.assignedTo),
        ownerName: scoped.employeeNameByUserId.get(String(t.assignedTo)) || `User ${t.assignedTo}`
      }));
      const uniqueOwners = new Set(reminders.map((r) => r.ownerName));
      return {
        actionLabel: 'Send Task Owner Reminders',
        isBulk: reminders.length > 1,
        affectedCount: reminders.length,
        summary: `Send deadline reminders for **${reminders.length} overdue ${highOnly ? 'high/critical ' : ''}task(s)** to **${uniqueOwners.size} owner(s)** (${[...uniqueOwners].join(', ')}).`,
        reasoning: 'Filtered overdue active tasks and resolved assigned owners.',
        warnings: reminders.length > 1 ? [`Sends ${reminders.length} reminder notifications.`] : [],
        args: { reminders }
      };
    },
    async execute({ args, user }) {
      const sent = [];
      const failed = [];
      for (const rem of args.reminders || []) {
        try {
          await notificationService.createNotification(rem.userId, {
            type: 'warning',
            category: 'task',
            priority: rem.priority === 'critical' || rem.priority === 'high' ? 'high' : 'normal',
            title: `Overdue Task Reminder: #${rem.taskId}`,
            message: `Reminder from ${user.name}: "${rem.title}" (${rem.priority} priority) is overdue.`
          });
          sent.push(rem);
        } catch (err) {
          failed.push({ ...rem, error: err.message });
        }
      }
      return {
        recordType: 'notifications',
        route: '/tasks',
        message: `Sent **${sent.length}** reminder notification(s)${failed.length ? ` (${failed.length} failed)` : ''}.`,
        record: { sent, failed }
      };
    }
  });

  registry.registerTool({
    name: 'redistribute_workload',
    module: 'tasks',
    label: 'Redistribute Overloaded Workloads',
    description: 'Reassign non-critical active tasks from overloaded employees to teammates with available capacity.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Optional department name to scope workload redistribution' },
        moves: {
          type: 'array',
          description: 'Optional explicit task reassignment moves',
          items: {
            type: 'object',
            properties: {
              taskId: { type: 'string' },
              fromUserId: { type: 'string' },
              toUserId: { type: 'string' }
            }
          }
        }
      }
    },
    async prepare({ user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const workload = aiService.evaluateWorkload(scoped.employees, scoped.tasks, user.role);
      const suggestions = workload.rebalancingSuggestions || [];
      if (suggestions.length === 0) {
        const err = new Error('No overloaded employees with available rebalancing targets were detected in your scope.');
        err.statusCode = 400;
        throw err;
      }
      const moves = [];
      const activeTasks = scoped.tasks.filter(isTaskActive);
      for (const sug of suggestions.slice(0, 5)) {
        const candidateTask = activeTasks.find(
          (t) => String(t.assignedTo) === String(sug.fromUserId) && t.priority !== 'critical'
        ) || activeTasks.find((t) => String(t.assignedTo) === String(sug.fromUserId));
        if (candidateTask) {
          moves.push({
            taskId: String(candidateTask.id),
            taskTitle: candidateTask.title,
            fromUserId: String(sug.fromUserId),
            fromName: sug.fromName,
            toUserId: String(sug.toUserId),
            toName: sug.toName
          });
        }
      }
      if (moves.length === 0) {
        const err = new Error('No movable active tasks found for overloaded staff.');
        err.statusCode = 400;
        throw err;
      }
      return {
        actionLabel: 'Redistribute Workload',
        isBulk: moves.length > 1,
        affectedCount: moves.length,
        summary: `Reassign **${moves.length} task(s)** to balance workload:\n` +
          moves.map((m) => `- #${m.taskId} "${m.taskTitle}": ${m.fromName} -> ${m.toName}`).join('\n'),
        reasoning: 'Calculated overloaded vs. available capacity in authorized scope.',
        warnings: moves.length > 1 ? [`Bulk reassignment affecting ${moves.length} tasks.`] : [],
        args: { moves }
      };
    },
    async execute({ args, user }) {
      const moved = [];
      for (const m of args.moves || []) {
        const updated = await taskService.updateTask(m.taskId, { assignedTo: m.toUserId }, user.id);
        moved.push(updated);
      }
      return {
        recordType: 'tasks',
        recordId: moved[0]?.id || null,
        route: '/tasks',
        message: `Redistributed **${moved.length} task(s)** across team members.`,
        record: moved
      };
    }
  });

  // ==================== TEAM UPDATE & PROGRESS ====================
  registry.registerTool({
    name: 'update_team',
    module: 'teams',
    label: 'Update Team Details',
    description: 'Rename or update description of an existing team.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        teamId: { type: 'string', description: 'ID of the team to update' },
        teamName: { type: 'string', description: 'Current name of the team' },
        name: { type: 'string', description: 'New team name' },
        description: { type: 'string', description: 'New team description' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const team =
        (args.teamId && data.teams.find((t) => String(t.id) === String(args.teamId))) ||
        resolveTeam(args.teamName || promptText, data.teams, memoryContext);
      if (!team) {
        throw new ClarificationError('Which team would you like to update?', {
          toolName: 'update_team',
          missingFields: ['teamId']
        });
      }
      const updates = {};
      if (args.name) updates.name = String(args.name).trim();
      else {
        const rm = String(promptText || '').match(/\bto\s+"?([A-Za-z0-9][A-Za-z0-9\s&-]{2,45})"?$/i);
        if (rm) updates.name = rm[1].trim();
      }
      if (args.description) updates.description = String(args.description).trim();
      if (Object.keys(updates).length === 0) {
        throw new ClarificationError(`What new name or description should team **${team.name}** have?`, {
          toolName: 'update_team',
          missingFields: ['updates'],
          draftArgs: { teamId: String(team.id) }
        });
      }
      return {
        actionLabel: 'Update Team',
        summary: `Update team **${team.name}** (${Object.entries(updates).map(([k, v]) => `${k}="${v}"`).join(', ')}).`,
        reasoning: `Matched team "${team.name}" in scope.`,
        warnings: [],
        args: { teamId: String(team.id), updates }
      };
    },
    async execute({ args, user }) {
      const updated = await teamService.updateTeam(String(args.teamId), args.updates, user);
      return {
        recordType: 'team',
        recordId: updated.id,
        route: '/teams',
        message: `Team **"${updated.name}"** updated successfully.`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'get_team_progress',
    module: 'teams',
    label: 'Inspect Team Progress & Members',
    description: 'View teams, members, and task completion progress in your authorized scope.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        teamId: { type: 'string', description: 'Optional team ID to inspect' },
        teamName: { type: 'string', description: 'Optional team name to inspect' }
      }
    },
    async prepare({ promptText, args, data, memoryContext }) {
      const team =
        (args.teamId && data.teams.find((t) => String(t.id) === String(args.teamId))) ||
        resolveTeam(promptText, data.teams || [], memoryContext);
      return {
        actionLabel: 'Team Progress',
        summary: team ? `Inspect progress for ${team.name}` : 'List teams & progress',
        args: { teamId: team ? String(team.id) : null }
      };
    },
    async execute({ args, user }) {
      if (args.teamId) {
        const [team, progress] = await Promise.all([
          teamService.getTeamById(args.teamId, user),
          teamService.getTeamProgress(args.teamId, user)
        ]);
        return {
          recordType: 'team',
          recordId: team.id,
          route: '/teams',
          message:
            `### Team Progress: **${team.name}**\n` +
            `- **Members**: ${(team.members || []).length} · **Completion Rate**: **${progress.completionRate}%** (${progress.completed}/${progress.totalTasks} tasks)\n` +
            `- **In Progress / Overdue**: ${progress.inProgress} · **Pending**: ${progress.pending}`,
          record: { team, progress }
        };
      }
      const teams = await teamService.getAllTeams(user);
      if (teams.length === 0) {
        return {
          recordType: 'teams',
          route: '/teams',
          message: 'No teams found in your authorized scope.',
          record: []
        };
      }
      const rows = teams
        .map((t) => `| ${t.name} | ${t.managerName || '—'} | ${(t.members || []).length} |`)
        .join('\n');
      return {
        recordType: 'teams',
        route: '/teams',
        message: `### Teams in Scope (${teams.length})\n\n| Team | Lead | Members |\n|---|---|---|\n${rows}`,
        record: teams
      };
    }
  });

  registry.registerTool({
    name: 'assign_employee_to_project',
    module: 'employees',
    label: 'Assign Employee to Project',
    description: 'Assign an employee to an existing CentralOps project and create an onboarding project task if needed.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        employeeId: { type: 'string' },
        userId: { type: 'string' },
        projectName: { type: 'string' }
      },
      required: ['userId', 'projectName']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const empMatch = args.userId
        ? { employee: (data.employees || []).find((e) => String(e.userId) === String(args.userId)) }
        : resolveEmployee(promptText, data.employees || [], memoryContext);
      if (empMatch.ambiguous) {
        throw new ClarificationError(
          `Multiple employees match that name (${empMatch.ambiguous.map((e) => e.name).join(', ')}). Please specify the full name.`,
          { toolName: 'assign_employee_to_project', missingFields: ['userId'], draftArgs: { ...args } }
        );
      }
      if (!empMatch.employee) {
        throw new ClarificationError('Which employee should I assign to the project?', {
          toolName: 'assign_employee_to_project',
          missingFields: ['userId'],
          draftArgs: { ...args }
        });
      }
      let projectName = args.projectName || resolveProject(promptText, data);
      if (!projectName) {
        const pm = String(promptText || '').match(/\bto\s+(?:the\s+)?([A-Za-z0-9\s&-]{3,50}?)\s+project\b/i);
        if (pm) projectName = pm[1].trim();
      }
      if (!projectName) {
        throw new ClarificationError(
          `Which project should **${empMatch.employee.name}** be assigned to?`,
          { toolName: 'assign_employee_to_project', missingFields: ['projectName'], draftArgs: { userId: String(empMatch.employee.userId) } }
        );
      }
      const matchedProject = (data.projects || []).find((p) =>
        String(p.name || '').toLowerCase().includes(projectName.toLowerCase())
      );
      const finalProjectName = matchedProject ? matchedProject.name : projectName;
      return {
        actionLabel: 'Assign Employee to Project',
        summary: `Assign **${empMatch.employee.name}** (${empMatch.employee.department}) to project **${finalProjectName}**.`,
        reasoning: `Resolved employee ${empMatch.employee.name} and project "${finalProjectName}".`,
        warnings: matchedProject ? [] : [`Project "${finalProjectName}" was not found in existing projects; will record assignment on employee profile and create an initial project task.`],
        args: {
          employeeId: String(empMatch.employee.id),
          userId: String(empMatch.employee.userId),
          employeeName: empMatch.employee.name,
          projectId: matchedProject ? String(matchedProject.id) : null,
          projectName: finalProjectName
        }
      };
    },
    async execute({ args, user }) {
      const dbService = require('../../utils/dbService');
      const emp = await employeeService.getEmployeeById(args.employeeId);
      const currentProjects = Array.isArray(emp.assignedProjects) ? emp.assignedProjects : [];
      const updatedProjects = Array.from(new Set([...currentProjects, args.projectName]));
      await employeeService.updateEmployee(args.employeeId, { assignedProjects: updatedProjects }, user.id);

      if (args.projectId) {
        const proj = await dbService.findById('projects', args.projectId);
        if (proj) {
          const teamMembers = Array.isArray(proj.assignedEmployees) ? proj.assignedEmployees : [];
          if (!teamMembers.map(String).includes(String(args.userId))) {
            await dbService.update('projects', args.projectId, {
              assignedEmployees: [...teamMembers, String(args.userId)]
            });
          }
        }
      }

      await notificationService.createNotification({
        userId: String(args.userId),
        type: 'project_assignment',
        title: `Assigned to ${args.projectName}`,
        message: `${user.name} assigned you to the "${args.projectName}" project.`,
        priority: 'medium',
        metadata: { projectName: args.projectName }
      });

      return {
        recordType: 'employee',
        recordId: String(args.employeeId),
        route: '/employees',
        message: `Assigned **${args.employeeName}** to project **${args.projectName}** and sent an assignment notification.`,
        record: { ...emp, assignedProjects: updatedProjects }
      };
    }
  });
}

module.exports = { registerWorkforceTaskExtendedTools };
