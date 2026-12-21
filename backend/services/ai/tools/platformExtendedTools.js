const complianceService = require('../../complianceService');
const analyticsService = require('../../analyticsService');
const notificationService = require('../../notificationService');
const profileService = require('../../profileService');
const aiService = require('../../aiService');
const intelligenceService = require('../intelligenceService');
const scopedContextService = require('../scopedContextService');
const {
  resolveEmployee,
  resolveTask,
  resolveMeeting,
  resolveTeam,
  resolveAlert,
  resolveResponsibleEmployeeForAlert,
  resolvePolicy,
  resolveInterview
} = require('../nlEntityResolver');

function registerPlatformExtendedTools(registry) {
  // ==================== CONTEXTUAL ENTITY NAVIGATION & DAILY DIGEST ====================
  registry.registerTool({
    name: 'navigate_to_entity',
    module: 'navigation',
    label: 'Navigate to Referenced Entity',
    description: 'Resolve a referenced employee, task, meeting, incident, alert, team, policy, or interview and navigate to its module.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'navigation',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        entityType: { type: 'string', enum: ['employee', 'task', 'meeting', 'incident', 'alert', 'team', 'policy', 'interview'], description: 'Entity type to open' },
        entityId: { type: 'string', description: 'Optional entity ID' },
        query: { type: 'string', description: 'Entity name or keyword to navigate to' }
      }
    },
    async prepare({ promptText, user, data, memoryContext, ClarificationError }) {
      const lower = String(promptText || '').toLowerCase();

      // 1. "employee responsible for this incident / alert"
      if (/\b(responsible|who\s+owns|owner|assignee)\b/.test(lower) && /\b(incident|alert)\b/.test(lower)) {
        const alert = resolveAlert(promptText, data.alerts, memoryContext);
        if (!alert) {
          throw new ClarificationError('Which incident or alert are you referring to?', {
            toolName: 'navigate_to_entity',
            missingFields: ['alert']
          });
        }
        const responsible = resolveResponsibleEmployeeForAlert(alert, data);
        if (!responsible?.employee) {
          return {
            actionLabel: 'Open Alerts Center',
            summary: 'Navigate to Alerts Center',
            args: { path: '/alerts', label: 'Alerts & Incidents', detail: `Could not resolve a specific assignee for "${alert.title}"; opening Alerts Center.` }
          };
        }
        if (user.role === 'employee' && String(responsible.employee.userId) !== String(user.id)) {
          const err = new Error('Employee directory profiles for other staff are restricted to Managers and Administrators.');
          err.statusCode = 403;
          err.isAuthorizationDenied = true;
          throw err;
        }
        return {
          actionLabel: `Open ${responsible.employee.name}`,
          summary: `Navigate to Employee Directory for ${responsible.employee.name}`,
          args: {
            path: '/employees',
            label: `Employee Directory (${responsible.employee.name})`,
            state: { highlightEmployeeId: responsible.employee.id, highlightUserId: responsible.employee.userId },
            detail: `${responsible.basis}.`
          }
        };
      }

      // 2. Named employee profile
      if (/\b(employee|person|profile|manager|lead)\b/.test(lower)) {
        if (/\bmy\s+profile\b/.test(lower)) {
          return {
            actionLabel: 'Open My Profile',
            summary: 'Navigate to My Profile',
            args: { path: '/profile', label: 'My Profile', detail: 'Opening your profile.' }
          };
        }
        const empRes = resolveEmployee(promptText, data.employees, memoryContext);
        if (empRes.employee) {
          if (user.role === 'employee' && String(empRes.employee.userId) !== String(user.id)) {
            const err = new Error('Your Employee role does not have access to the Employee Directory.');
            err.statusCode = 403;
            err.isAuthorizationDenied = true;
            throw err;
          }
          return {
            actionLabel: `Open ${empRes.employee.name}`,
            summary: `Navigate to ${empRes.employee.name}`,
            args: {
              path: '/employees',
              label: `Employee Directory (${empRes.employee.name})`,
              state: { highlightEmployeeId: empRes.employee.id },
              detail: `Resolved **${empRes.employee.name}** (${empRes.employee.position}, ${empRes.employee.department}).`
            }
          };
        }
      }

      // 3. Task, Meeting, Incident/Alert, Team, Policy, Interview
      if (/\btask\b/.test(lower)) {
        const task = resolveTask(promptText, data.tasks, memoryContext);
        return {
          actionLabel: 'Open Tasks',
          summary: 'Navigate to Tasks',
          args: {
            path: '/tasks',
            label: task ? `Task #${task.id}: ${task.title}` : 'Tasks Management',
            state: task ? { highlightTaskId: task.id } : undefined,
            detail: task ? `Opening **Tasks** focused on #${task.id} ("${task.title}").` : 'Opening **Tasks Management**.'
          }
        };
      }
      if (/\bmeeting\b/.test(lower)) {
        const mtg = resolveMeeting(promptText, data.meetings, memoryContext, { user, data });
        return {
          actionLabel: 'Open Meetings',
          summary: 'Navigate to Meetings',
          args: {
            path: '/meetings',
            label: mtg ? mtg.title : 'Meetings Schedule',
            state: mtg ? { highlightMeetingId: mtg.id } : undefined,
            detail: mtg ? `Opening **Meetings** for "${mtg.title}" (${mtg.date}).` : 'Opening **Meetings Schedule**.'
          }
        };
      }
      if (/\b(incident|alert)\b/.test(lower)) {
        const alert = resolveAlert(promptText, data.alerts, memoryContext);
        return {
          actionLabel: 'Open Alerts & Incidents',
          summary: 'Navigate to Alerts',
          args: {
            path: '/alerts',
            label: alert ? alert.title : 'Alerts & Incidents',
            state: { activeTab: 'alerts', ...(alert ? { highlightAlertId: alert.id } : {}) },
            detail: alert ? `Opening **Alerts** for #${alert.id} ("${alert.title}").` : 'Opening **Alerts & Incidents**.'
          }
        };
      }
      if (/\bteam\b/.test(lower)) {
        const team = resolveTeam(promptText, data.teams, memoryContext);
        return {
          actionLabel: 'Open Teams',
          summary: 'Navigate to Teams',
          args: {
            path: '/teams',
            label: team ? team.name : 'Teams',
            detail: team ? `Opening **Teams** for "${team.name}".` : 'Opening **Teams**.'
          }
        };
      }
      if (/\bpolicy\b/.test(lower)) {
        const pol = resolvePolicy(promptText, data.compliance, memoryContext);
        return {
          actionLabel: 'Open Compliance',
          summary: 'Navigate to Compliance',
          args: {
            path: '/compliance',
            label: pol ? pol.title : 'Compliance & Policies',
            detail: pol ? `Opening **Compliance** for "${pol.title}".` : 'Opening **Compliance & Policies**.'
          }
        };
      }
      if (/\b(interview|candidate)\b/.test(lower)) {
        if (user.role === 'employee') {
          const err = new Error('Candidate interviews are restricted to Managers and Administrators.');
          err.statusCode = 403;
          err.isAuthorizationDenied = true;
          throw err;
        }
        const iv = resolveInterview(promptText, data.interviews, memoryContext);
        return {
          actionLabel: 'Open Interviews',
          summary: 'Navigate to Interviews',
          args: {
            path: '/interviews',
            label: iv ? iv.candidateName : 'Interviews & Hiring',
            detail: iv ? `Opening **Interviews** for ${iv.candidateName}.` : 'Opening **Interviews & Hiring**.'
          }
        };
      }

      throw new ClarificationError(
        'Which record or module would you like me to open? (e.g., an employee, task, meeting, or incident)',
        { toolName: 'navigate_to_entity', missingFields: ['entity'] }
      );
    },
    async execute({ args }) {
      return {
        recordType: 'navigation',
        route: args.path,
        clientEffect: {
          type: 'navigate',
          path: args.path,
          label: args.label,
          ...(args.state ? { state: args.state } : {})
        },
        message: `${args.detail || `Opening **${args.label}**.`} ([${args.path}](${args.path}))`
      };
    }
  });

  registry.registerTool({
    name: 'get_daily_attention_digest',
    module: 'analytics',
    label: 'Daily Operations Attention Digest',
    description: 'Cross-module triage showing overdue tasks, urgent queue items, upcoming meetings, unacknowledged alerts, and pending compliance.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        includeCompleted: { type: 'boolean', description: 'Whether to include recently completed items in the digest' }
      }
    },
    async execute({ user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      const pq = await intelligenceService.getPriorityQueue(user, scoped);
      const now = Date.now();
      const overdue = scoped.tasks.filter(
        (t) => t.status !== 'completed' && t.status !== 'cancelled' && (t.status === 'overdue' || (t.deadline && new Date(t.deadline).getTime() < now))
      );
      const todayISO = new Date().toISOString().slice(0, 10);
      const todayMeetings = scoped.meetings.filter((m) => m.status === 'scheduled' && String(m.date).startsWith(todayISO));
      const unackAlerts = scoped.alerts.filter((a) => a.status === 'active' && !a.acknowledged);
      const pendingPolicies = scoped.compliance.filter(
        (p) => p.requiresAcknowledgment && !(p.acknowledgedBy || []).map(String).includes(String(user.id))
      );
      const unreadNotifs = (scoped.notifications || []).filter((n) => !n.read);

      const topTasks = (pq.queue || [])
        .slice(0, 5)
        .map((q) => `- **#${q.id} ${q.title}** (${q.urgencyLabel.toUpperCase()}, ${q.priorityScore}/100 · ${q.assigneeName})`)
        .join('\n');

      return {
        recordType: 'daily_digest',
        route: '/priority-queue',
        message:
          `### Daily Attention Triage (${scoped.scope} scope)\n` +
          `- **Overdue Tasks**: ${overdue.length} · **Critical/Urgent Queue**: ${pq.summary.criticalCount + pq.summary.urgentCount}\n` +
          `- **Unacknowledged Alerts/Incidents**: ${unackAlerts.length}\n` +
          `- **Scheduled Meetings Today**: ${todayMeetings.length}\n` +
          `- **Policies Awaiting Your Acknowledgment**: ${pendingPolicies.length} · **Unread Notifications**: ${unreadNotifs.length}\n` +
          (topTasks ? `\n**Top Priority Items:**\n${topTasks}` : ''),
        record: {
          overdueCount: overdue.length,
          prioritySummary: pq.summary,
          unacknowledgedAlertsCount: unackAlerts.length,
          todayMeetingsCount: todayMeetings.length,
          pendingPoliciesCount: pendingPolicies.length,
          unreadNotificationsCount: unreadNotifs.length
        }
      };
    }
  });

  // ==================== COMPLIANCE EXTENDED ====================
  registry.registerTool({
    name: 'get_my_compliance_status',
    module: 'compliance',
    label: 'Check My Compliance Status',
    description: 'Check your personal compliance acknowledgment rate and pending policies.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        pendingOnly: { type: 'boolean', description: 'If true, focus on unacknowledged policies' }
      }
    },
    async execute({ user }) {
      const status = await complianceService.getUserComplianceStatus(user.id);
      const pendingList = (status.pendingPolicies || [])
        .map((p) => `- #${p.id} **${p.title}** (${p.category})`)
        .join('\n');
      return {
        recordType: 'compliance_status',
        route: '/compliance',
        message:
          `### Your Compliance Status\n` +
          `- **Compliance Rate**: **${status.complianceRate}%** (${status.acknowledged}/${status.total} acknowledged)\n` +
          `- **Pending Policies**: ${status.pending}\n` +
          (pendingList ? `\n**Awaiting Your Acknowledgment:**\n${pendingList}` : '\nAll required policies are acknowledged.'),
        record: status
      };
    }
  });

  registry.registerTool({
    name: 'run_compliance_check',
    module: 'compliance',
    label: 'Run Compliance Gap Check',
    description: 'Scan active policies for acknowledgment gaps below 80% and generate alerts (Admin only).',
    allowedRoles: ['admin'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        thresholdPercent: { type: 'number', description: 'Minimum acknowledgment percentage threshold (default 80)' }
      }
    },
    async prepare() {
      return {
        actionLabel: 'Run Compliance Gap Check',
        summary: 'Scan all active compliance policies and generate alerts for policies below 80% acknowledgment.',
        reasoning: 'Admin-only compliance governance check.',
        warnings: [],
        args: {}
      };
    },
    async execute() {
      const res = await complianceService.checkComplianceIssues();
      return {
        recordType: 'compliance_check',
        route: '/compliance',
        message: `Compliance gap check finished: **${res.alertsCreated || 0}** new compliance gap alert(s) created.`,
        record: res
      };
    }
  });

  registry.registerTool({
    name: 'update_policy',
    module: 'compliance',
    label: 'Update Compliance Policy',
    description: 'Revise an existing compliance policy title, category, status, or description (Admin only).',
    allowedRoles: ['admin'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        policyId: { type: 'string', description: 'ID of the compliance policy to update' },
        title: { type: 'string', description: 'Updated policy title' },
        description: { type: 'string', description: 'Updated policy description' },
        category: { type: 'string', description: 'Updated policy category' },
        status: { type: 'string', enum: ['active', 'draft', 'archived'], description: 'Updated policy lifecycle status' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const policies = await complianceService.getAllPolicies();
      const policy =
        (args.policyId && policies.find((p) => String(p.id) === String(args.policyId))) ||
        resolvePolicy(promptText, policies.length ? policies : data.compliance, memoryContext);
      if (!policy) {
        throw new ClarificationError('Which compliance policy ID or title should I update?', {
          toolName: 'update_policy',
          missingFields: ['policyId']
        });
      }
      const updates = {};
      if (args.title) updates.title = String(args.title).trim();
      if (args.description) updates.description = String(args.description).trim();
      if (args.category) updates.category = String(args.category).trim();
      if (args.status) updates.status = args.status;
      if (/\barchive|inactive\b/i.test(promptText)) updates.status = 'inactive';
      if (Object.keys(updates).length === 0) {
        throw new ClarificationError(`What update should be applied to policy #${policy.id} ("${policy.title}")?`, {
          toolName: 'update_policy',
          missingFields: ['updates'],
          draftArgs: { policyId: String(policy.id) }
        });
      }
      return {
        actionLabel: 'Update Compliance Policy',
        summary: `Update policy #${policy.id} (**"${policy.title}"**): ${Object.entries(updates).map(([k, v]) => `${k}="${v}"`).join(', ')}.`,
        reasoning: 'Admin-only compliance policy update.',
        warnings: [],
        args: { policyId: String(policy.id), updates }
      };
    },
    async execute({ args, user }) {
      const updated = await complianceService.updatePolicy(String(args.policyId), args.updates, user.id);
      return {
        recordType: 'compliance_policy',
        recordId: updated.id,
        route: '/compliance',
        message: `Compliance policy #${updated.id} (**"${updated.title}"**) updated.`,
        record: updated
      };
    }
  });

  // ==================== PLATFORM HEALTH, SCAN, SEARCH, NOTIFICATIONS & PROFILE ====================
  registry.registerTool({
    name: 'run_operations_scan',
    module: 'analytics',
    label: 'Run Full Operations Intelligence Scan',
    description: 'Run task delay-risk analysis, employee workload checks, and compliance gap checks.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    timeoutMs: 25000,
    parameters: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['full', 'tasks', 'workloads', 'compliance'], description: 'Scan scope (default full)' }
      }
    },
    async prepare() {
      return {
        actionLabel: 'Run Operations Intelligence Scan',
        summary: 'Execute workspace-wide task risk scan, workload overload checks, and compliance gap scan.',
        reasoning: 'Runs aiService.runOperationsScan across live collections.',
        warnings: ['May emit alerts if critical task delay risks or compliance gaps are detected.'],
        args: {}
      };
    },
    async execute({ user }) {
      const res = await aiService.runOperationsScan(user);
      return {
        recordType: 'operations_scan',
        route: '/ai-assistant',
        message:
          `### Operations Intelligence Scan Completed\n` +
          `- **Tasks Analyzed**: ${res.taskAnalysis?.tasksAnalyzed ?? 0}\n` +
          `- **Employees Checked**: ${res.employeesChecked ?? 0}\n` +
          `- **Compliance Alerts Created**: ${res.complianceCheck?.alertsCreated ?? 0}\n` +
          `- **Updated Health Score**: **${res.overview?.health?.overall ?? '—'}/100** (${res.overview?.health?.healthLabel || '—'})`,
        record: res
      };
    }
  });

  registry.registerTool({
    name: 'get_system_health',
    module: 'analytics',
    label: 'Check System & Database Health',
    description: 'Inspect platform collection status and record counts (Admin only).',
    allowedRoles: ['admin'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        includeCounts: { type: 'boolean', description: 'Include per-collection record counts (default true)' }
      }
    },
    async execute() {
      const health = await analyticsService.getSystemHealth();
      const rows = Object.entries(health.collections || {})
        .map(([col, info]) => `| ${col} | ${info.status} | ${info.count ?? '—'} |`)
        .join('\n');
      return {
        recordType: 'system_health',
        route: '/dashboard',
        message:
          `### CentralOps System Health (**${String(health.status).toUpperCase()}**)\n\n` +
          `| Collection | Status | Records |\n|---|---|---|\n${rows}`,
        record: health
      };
    }
  });

  registry.registerTool({
    name: 'global_command_search',
    module: 'navigation',
    label: 'Global Workspace Search',
    description: 'Search across modules, employees, tasks, and meetings in your authorized scope.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keyword or phrase across workspace entities' }
      },
      required: ['query']
    },
    async prepare({ promptText, args }) {
      const cleaned = String(args.query || promptText || '')
        .replace(/^search\s+(?:the\s+)?(?:workspace|centralops|everything|across\s+modules)\s+for\s+/i, '')
        .trim();
      return {
        actionLabel: 'Global Workspace Search',
        summary: `Search workspace for "${cleaned}"`,
        args: { query: cleaned }
      };
    },
    async execute({ args, user }) {
      const res = await intelligenceService.commandSearch(args.query, user);
      const parts = [];
      if (res.employees?.length) parts.push(`**Employees (${res.employees.length})**: ${res.employees.map((e) => e.name).join(', ')}`);
      if (res.tasks?.length) parts.push(`**Tasks (${res.tasks.length})**: ${res.tasks.map((t) => `#${t.id} ${t.title}`).join(', ')}`);
      if (res.meetings?.length) parts.push(`**Meetings (${res.meetings.length})**: ${res.meetings.map((m) => `${m.title} (${m.date})`).join(', ')}`);
      if (res.modules?.length) parts.push(`**Modules (${res.modules.length})**: ${res.modules.map((m) => m.label).join(', ')}`);
      return {
        recordType: 'search_results',
        route: '/ai-assistant',
        message:
          parts.length > 0
            ? `### Search Results for "${args.query}" (${res.scope} scope)\n\n${parts.map((p) => `- ${p}`).join('\n')}`
            : `No matching records found for "${args.query}" in your ${res.scope} scope.`,
        record: res
      };
    }
  });

  registry.registerTool({
    name: 'delete_notification',
    module: 'notifications',
    label: 'Delete Notification',
    description: 'Delete one of your personal notifications by ID.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        notificationId: { type: 'string', description: 'ID of the notification to delete' }
      },
      required: ['notificationId']
    },
    async prepare({ promptText, args, user, ClarificationError }) {
      const list = await notificationService.getNotifications(user.id);
      const idMatch = String(promptText || '').match(/notification\s*#?\s*([A-Za-z0-9-]+)/i);
      const targetId = args.notificationId || idMatch?.[1];
      const target = targetId
        ? list.find((n) => String(n.id) === String(targetId))
        : /\blatest\b/i.test(promptText)
          ? list[0]
          : null;
      if (!target) {
        throw new ClarificationError('Which notification should be deleted? Provide its ID or say "delete latest notification".', {
          toolName: 'delete_notification',
          missingFields: ['notificationId']
        });
      }
      return {
        actionLabel: 'Delete Notification',
        summary: `Delete notification "${target.title}" (#${target.id}).`,
        reasoning: 'Verified notification belongs to your user account.',
        warnings: [],
        args: { notificationId: String(target.id), title: target.title }
      };
    },
    async execute({ args, user }) {
      const owned = await notificationService.getNotifications(user.id);
      if (!owned.some((n) => String(n.id) === String(args.notificationId))) {
        const err = new Error('Notification not found in your account.');
        err.statusCode = 404;
        throw err;
      }
      await notificationService.deleteNotification(String(args.notificationId), user.id);
      return {
        recordType: 'notifications',
        recordId: String(args.notificationId),
        route: '/alerts',
        message: `Notification #${args.notificationId} deleted.`,
        record: { id: String(args.notificationId), deleted: true }
      };
    }
  });

  registry.registerTool({
    name: 'get_my_profile_and_activity',
    module: 'profile',
    label: 'View My Profile & Recent Activity',
    description: 'View your personal CentralOps account details and recent audit activity.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        includeActivity: { type: 'boolean', description: 'Include recent audit activity entries (default true)' }
      }
    },
    async execute({ user }) {
      const [profile, activity] = await Promise.all([
        profileService.getProfile(user.id),
        profileService.getActivity(user.id)
      ]);
      const actLines = (activity || [])
        .slice(0, 6)
        .map((a) => `- ${a.timestamp ? new Date(a.timestamp).toLocaleString() : '—'}: **${a.action}** (${a.targetResource || 'system'})`)
        .join('\n');
      return {
        recordType: 'profile',
        recordId: String(user.id),
        route: '/profile',
        message:
          `### My Profile: **${profile.name}**\n` +
          `- **Email**: ${profile.email} · **Role**: ${String(profile.role).toUpperCase()}\n` +
          (profile.phone ? `- **Phone**: ${profile.phone}\n` : '') +
          (profile.bio ? `- **Bio**: ${profile.bio}\n` : '') +
          `\n**Recent Activity (${activity.length}):**\n${actLines || '- No recent activity logged.'}`,
        record: { profile, activity }
      };
    }
  });
}

module.exports = { registerPlatformExtendedTools };
