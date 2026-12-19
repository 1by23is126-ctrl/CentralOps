const { incidentService, INCIDENT_LIFECYCLE_STATUSES, SEVERITY_LEVELS } = require('../../incidentService');
const intelligenceService = require('../intelligenceService');
const scopedContextService = require('../scopedContextService');
const { resolveAlert, resolveDepartment, resolveEmployee } = require('../nlEntityResolver');

function findIncidentFromPromptOrArgs(args, promptText, data, memoryContext) {
  const alerts = data?.alerts || [];
  if (args?.incidentId || args?.alertId) {
    const idStr = String(args.incidentId || args.alertId);
    const byId = alerts.find((a) => String(a.id) === idStr);
    if (byId) return byId;
  }
  return resolveAlert(promptText, alerts, memoryContext);
}

function registerIncidentAndIntelligenceTools(registry) {
  // ==================== INCIDENT LIFECYCLE, SLA & RECURRENCE ====================
  registry.registerTool({
    name: 'investigate_incident',
    module: 'incidents',
    label: 'Investigate Incident Details & Timeline',
    description: 'Retrieve full incident lifecycle state, SLA deadlines/breach countdown, ownership, escalation history, timeline, and linked recurrence patterns.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        incidentId: { type: 'string' }
      },
      required: ['incidentId']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const target = findIncidentFromPromptOrArgs(args, promptText, data, memoryContext);
      if (!target) {
        throw new ClarificationError('Which incident should I investigate? Please specify an incident ID or title.', {
          toolName: 'investigate_incident',
          missingFields: ['incidentId']
        });
      }
      return {
        actionLabel: 'Investigate Incident',
        summary: `Inspect incident #${target.id} ("${target.title}")`,
        args: { incidentId: String(target.id) }
      };
    },
    async execute({ args, user }) {
      const inc = await incidentService.getIncidentById(String(args.incidentId), user);
      const timelineLines = (inc.timeline || [])
        .slice(-6)
        .map((t) => `- [${String(t.timestamp).slice(0, 16)}] **${t.type}** (${t.actorName || 'System'}): ${t.summary}`)
        .join('\n');
      return {
        recordType: 'incident',
        recordId: String(inc.id),
        route: '/alerts',
        message:
          `### Incident Investigation: #${inc.id} — ${inc.title}\n` +
          `- **Lifecycle Status**: \`${inc.lifecycleStatus}\` · **Severity**: **${String(inc.severity).toUpperCase()}** · **Priority**: \`${inc.priority}\`\n` +
          `- **Department / Area**: ${inc.department || 'Operations'} (${inc.operationalArea})\n` +
          `- **Assigned To**: ${inc.assignedToName || 'Unassigned'} · **Responsible Manager**: ${inc.responsibleManagerName || 'Unassigned'}\n` +
          `- **SLA Status**: \`${inc.sla.overallSlaStatus}\` · Response: ${inc.sla.responseStatus} (${inc.sla.responseRemainingHuman}) · Resolution: ${inc.sla.resolutionStatus} (${inc.sla.resolutionRemainingHuman})\n` +
          `- **Escalation Level**: L${inc.escalationLevel}${inc.reopenedCount ? ` · Reopened ${inc.reopenedCount}x` : ''}\n` +
          (timelineLines ? `\n**Recent Timeline:**\n${timelineLines}` : ''),
        record: inc
      };
    }
  });

  registry.registerTool({
    name: 'update_incident_status',
    module: 'incidents',
    label: 'Update Incident Lifecycle Status',
    description: 'Transition an incident across lifecycle stages (open, acknowledged, investigating, in-progress, resolved, closed, reopened) with timeline audit entry.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        incidentId: { type: 'string' },
        lifecycleStatus: { type: 'string', enum: INCIDENT_LIFECYCLE_STATUSES },
        comment: { type: 'string' },
        resolutionNotes: { type: 'string' }
      },
      required: ['incidentId', 'lifecycleStatus']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const target = findIncidentFromPromptOrArgs(args, promptText, data, memoryContext);
      if (!target) {
        throw new ClarificationError('Which incident status should be updated? Specify its ID or title.', {
          toolName: 'update_incident_status',
          missingFields: ['incidentId']
        });
      }
      const lower = String(promptText || '').toLowerCase();
      let nextStatus = args.lifecycleStatus ? String(args.lifecycleStatus).toLowerCase() : null;
      if (!nextStatus) {
        if (/\breopen(?:ed)?\b/.test(lower)) nextStatus = 'reopened';
        else if (/\bclose(?:d)?\b/.test(lower)) nextStatus = 'closed';
        else if (/\bresolv(?:e|ed)\b/.test(lower)) nextStatus = 'resolved';
        else if (/\bin[- ]progress\b/.test(lower)) nextStatus = 'in-progress';
        else if (/\binvestigat(?:e|ing)\b/.test(lower)) nextStatus = 'investigating';
        else if (/\backnowledg(?:e|ed)\b/.test(lower)) nextStatus = 'acknowledged';
      }
      if (!nextStatus || !INCIDENT_LIFECYCLE_STATUSES.includes(nextStatus)) {
        throw new ClarificationError(
          `Which status should incident #${target.id} transition to? (${INCIDENT_LIFECYCLE_STATUSES.join(', ')})`,
          { toolName: 'update_incident_status', missingFields: ['lifecycleStatus'], draftArgs: { incidentId: String(target.id) } }
        );
      }
      const noteMatch = String(promptText || '').match(/\b(?:notes?|comment|because|reason)\s*[:—-]\s*(.+)$/i);
      const comment = args.comment || args.resolutionNotes || noteMatch?.[1]?.trim() || '';
      return {
        actionLabel: 'Update Incident Status',
        summary: `Transition incident #${target.id} ("${target.title}") to **${nextStatus}**${comment ? ` with note "${comment.slice(0, 80)}"` : ''}.`,
        reasoning: `Validated target incident #${target.id} lifecycle transition.`,
        warnings: [],
        args: {
          incidentId: String(target.id),
          lifecycleStatus: nextStatus,
          ...(comment ? { comment, ...(nextStatus === 'resolved' || nextStatus === 'closed' ? { resolutionNotes: comment } : {}) } : {})
        }
      };
    },
    async execute({ args, user }) {
      const updated = await incidentService.transitionLifecycle(
        String(args.incidentId),
        { lifecycleStatus: args.lifecycleStatus, comment: args.comment, resolutionNotes: args.resolutionNotes },
        user
      );
      return {
        recordType: 'incident',
        recordId: String(updated.id),
        route: '/alerts',
        message: `Incident #${updated.id} ("${updated.title}") transitioned to **${updated.lifecycleStatus}** (SLA: \`${updated.sla.overallSlaStatus}\`).`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'assign_incident',
    module: 'incidents',
    label: 'Assign / Reassign Incident Owner',
    description: 'Assign an employee, responsible manager, or escalation owner to an operational incident.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        incidentId: { type: 'string' },
        assignedTo: { type: 'string' },
        responsibleManagerId: { type: 'string' },
        escalationOwnerId: { type: 'string' }
      },
      required: ['incidentId']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const target = findIncidentFromPromptOrArgs(args, promptText, data, memoryContext);
      if (!target) {
        throw new ClarificationError('Which incident would you like to assign? Specify its ID or title.', {
          toolName: 'assign_incident',
          missingFields: ['incidentId']
        });
      }
      let assignedTo = args.assignedTo ? String(args.assignedTo) : undefined;
      let assigneeName = null;
      if (!assignedTo && !args.responsibleManagerId && !args.escalationOwnerId) {
        const res = resolveEmployee(promptText, data.employees, memoryContext);
        if (res.employee) {
          assignedTo = String(res.employee.userId);
          assigneeName = res.employee.name;
        }
      } else if (assignedTo) {
        assigneeName = data.employeeNameByUserId?.get(assignedTo) || assignedTo;
      }

      if (!assignedTo && !args.responsibleManagerId && !args.escalationOwnerId) {
        throw new ClarificationError(
          `Which employee or manager in your scope should receive incident #${target.id} ("${target.title}")?`,
          { toolName: 'assign_incident', missingFields: ['assignedTo'], draftArgs: { incidentId: String(target.id) } }
        );
      }

      return {
        actionLabel: 'Assign Incident',
        summary: `Assign incident #${target.id} ("${target.title}") to **${assigneeName || `manager #${args.responsibleManagerId || args.escalationOwnerId}`}**.`,
        reasoning: `Resolved target incident #${target.id} and owner within authorized scope.`,
        warnings: [],
        args: {
          incidentId: String(target.id),
          ...(assignedTo !== undefined ? { assignedTo } : {}),
          ...(args.responsibleManagerId !== undefined ? { responsibleManagerId: String(args.responsibleManagerId) } : {}),
          ...(args.escalationOwnerId !== undefined ? { escalationOwnerId: String(args.escalationOwnerId) } : {})
        }
      };
    },
    async execute({ args, user }) {
      const updated = await incidentService.assignIncident(String(args.incidentId), args, user);
      return {
        recordType: 'incident',
        recordId: String(updated.id),
        route: '/alerts',
        message: `Incident #${updated.id} assigned to **${updated.assignedToName || 'Unassigned'}** (Manager: ${updated.responsibleManagerName || 'Unassigned'}).`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'escalate_incident',
    module: 'incidents',
    label: 'Escalate Incident & Notify Managers',
    description: 'Escalate an incident escalation level and severity based on SLA/impact, notify responsible managers, and record escalation audit trail.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        incidentId: { type: 'string' },
        severity: { type: 'string', enum: SEVERITY_LEVELS },
        escalateToUserId: { type: 'string' },
        reason: { type: 'string' }
      },
      required: ['incidentId']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const target = findIncidentFromPromptOrArgs(args, promptText, data, memoryContext);
      if (!target) {
        throw new ClarificationError('Which incident should be escalated? Specify its ID or title.', {
          toolName: 'escalate_incident',
          missingFields: ['incidentId']
        });
      }
      const lower = String(promptText || '').toLowerCase();
      const severity =
        args.severity && SEVERITY_LEVELS.includes(String(args.severity).toLowerCase())
          ? String(args.severity).toLowerCase()
          : /\bcritical\b/.test(lower)
            ? 'critical'
            : null;
      const reasonMatch = String(promptText || '').match(/\b(?:reason|because|due\s+to)\s*[:—-]?\s*(.+)$/i);
      const reason = args.reason || reasonMatch?.[1]?.trim() || 'Escalated due to SLA risk / operational severity';
      return {
        actionLabel: 'Escalate Incident',
        summary: `Escalate incident #${target.id} ("${target.title}")${severity ? ` to **${severity}** severity` : ''} and notify responsible management.`,
        reasoning: `Prepared escalation for incident #${target.id}.`,
        warnings: ['Escalates incident level, sends priority notifications to management, and records audit log.'],
        args: {
          incidentId: String(target.id),
          ...(severity ? { severity } : {}),
          ...(args.escalateToUserId ? { escalateToUserId: String(args.escalateToUserId) } : {}),
          reason
        }
      };
    },
    async execute({ args, user }) {
      const updated = await incidentService.escalateIncident(String(args.incidentId), args, user);
      return {
        recordType: 'incident',
        recordId: String(updated.id),
        route: '/alerts',
        message: `Incident #${updated.id} escalated to **L${updated.escalationLevel}** (${String(updated.severity).toUpperCase()} severity; escalation owner: ${updated.escalationOwnerName || 'Management'}).`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'add_incident_comment',
    module: 'incidents',
    label: 'Add Incident Investigation Comment',
    description: 'Record an investigation update or resolution comment on an incident timeline.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        incidentId: { type: 'string' },
        comment: { type: 'string' }
      },
      required: ['incidentId', 'comment']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const target = findIncidentFromPromptOrArgs(args, promptText, data, memoryContext);
      if (!target) {
        throw new ClarificationError('Which incident should this comment be added to?', {
          toolName: 'add_incident_comment',
          missingFields: ['incidentId']
        });
      }
      const noteMatch = String(promptText || '').match(/\b(?:comment|note)\s*[:—-]\s*(.+)$/i);
      const comment = args.comment || noteMatch?.[1]?.trim() || '';
      if (!comment) {
        throw new ClarificationError(`What comment would you like to add to incident #${target.id}?`, {
          toolName: 'add_incident_comment',
          missingFields: ['comment'],
          draftArgs: { incidentId: String(target.id) }
        });
      }
      return {
        actionLabel: 'Add Incident Comment',
        summary: `Add comment on incident #${target.id}: "${comment.slice(0, 90)}"`,
        reasoning: `Matched incident #${target.id}.`,
        warnings: [],
        args: { incidentId: String(target.id), comment }
      };
    },
    async execute({ args, user }) {
      const updated = await incidentService.addComment(String(args.incidentId), { comment: args.comment }, user);
      return {
        recordType: 'incident',
        recordId: String(updated.id),
        route: '/alerts',
        message: `Comment added to incident #${updated.id} timeline.`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'inspect_incident_sla',
    module: 'incidents',
    label: 'Inspect Incident SLA Status & Breaches',
    description: 'Check active incidents for SLA breaches, approaching SLA deadlines, remaining time, and responsible managers.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        severity: { type: 'string', enum: SEVERITY_LEVELS }
      }
    },
    async prepare({ promptText, args }) {
      const lower = String(promptText || '').toLowerCase();
      const severity =
        args.severity && SEVERITY_LEVELS.includes(String(args.severity).toLowerCase())
          ? String(args.severity).toLowerCase()
          : /\bcritical\b/.test(lower)
            ? 'critical'
            : /\bhigh\b/.test(lower)
              ? 'high'
              : null;
      return {
        actionLabel: 'Inspect Incident SLA Status',
        summary: `Inspect incident SLA compliance${severity ? ` (${severity})` : ''}`,
        args: { severity }
      };
    },
    async execute({ args, user, data }) {
      const slaReport = await incidentService.inspectSlaStatus({ severity: args.severity || null }, user, data);
      const urgent = [...slaReport.breached, ...slaReport.approachingBreach];
      const rows = urgent
        .slice(0, 12)
        .map(
          (i) =>
            `| #${i.id} | ${i.title} | ${String(i.severity).toUpperCase()} | ${i.sla.overallSlaStatus} | ${i.sla.resolutionRemainingHuman} | ${i.responsibleManagerName || 'Unassigned'} (ID:${i.responsibleManagerId || '—'}) |`
        )
        .join('\n');

      return {
        recordType: 'incident_sla',
        recordId: urgent[0]?.id ? String(urgent[0].id) : null,
        route: '/alerts',
        message:
          `### Incident SLA Inspection\n` +
          `- **Active Incidents**: ${slaReport.totalActiveIncidents} · **Breached**: ${slaReport.breachedCount} · **Approaching Breach**: ${slaReport.approachingBreachCount} · **On Track**: ${slaReport.onTrackCount}\n` +
          (rows
            ? `\n| ID | Incident | Severity | SLA Status | Remaining | Responsible Manager |\n|---|---|---|---|---|---|\n${rows}`
            : '\nAll active incidents in scope are currently within SLA windows.'),
        record: slaReport
      };
    }
  });

  registry.registerTool({
    name: 'analyze_incident_recurrence',
    module: 'incidents',
    label: 'Analyze Recurring Incident Patterns',
    description: 'Identify repeated incidents, recurring keywords, reopened counts, and associated operational areas or teams.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string' }
      }
    },
    async prepare({ promptText, args, data }) {
      const department = args.department || resolveDepartment(promptText, data) || null;
      return {
        actionLabel: 'Analyze Incident Recurrence',
        summary: `Analyze recurring incident patterns${department ? ` in ${department}` : ''}`,
        args: { department }
      };
    },
    async execute({ args, user, data }) {
      const rec = await incidentService.analyzeRecurrence(user, { department: args.department || null }, data);
      const areaLines = rec.recurringAreas
        .map((a) => `- **${a.area}**: ${a.count} incident(s) (${a.activeCount} active, ${a.reopenedTotal} reopened)`)
        .join('\n');
      const patternLines = rec.recurringPatterns
        .slice(0, 6)
        .map((p) => `- Keyword **"${p.pattern}"**: ${p.count} incidents (${p.incidents.map((i) => `#${i.id}`).join(', ')})`)
        .join('\n');
      return {
        recordType: 'incident_recurrence',
        route: '/alerts',
        message:
          `### Incident Recurrence Analysis (${rec.totalIncidentsAnalyzed} incidents analyzed)\n` +
          (areaLines ? `\n**Associated Operational Areas:**\n${areaLines}\n` : '') +
          (patternLines ? `\n**Repeated Issue Patterns:**\n${patternLines}\n` : '\nNo multi-incident keyword clusters detected yet.\n') +
          `\n_${rec.neutralityNote}_`,
        record: rec
      };
    }
  });

  // ==================== OPERATIONAL INTELLIGENCE TOOLS ====================
  registry.registerTool({
    name: 'compare_monthly_performance',
    module: 'analytics',
    label: 'Compare Month-over-Month Performance',
    description: 'Compare current month vs previous month tasks, completion rate, overdue tasks, incidents, and meetings using explicit database windows.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string' }
      }
    },
    async prepare({ promptText, args, data }) {
      const department = args.department || resolveDepartment(promptText, data) || null;
      return {
        actionLabel: 'Month-over-Month Comparison',
        summary: `Compare current month vs previous month metrics${department ? ` (${department})` : ''}`,
        args: { department }
      };
    },
    async execute({ args, user }) {
      const bi = await intelligenceService.getBusinessIntelligence(user, { department: args.department || null });
      const mom = bi.calculatedMetrics.monthOverMonth;
      const dr = mom.dateRanges;
      const rows = Object.values(mom.metrics)
        .map(
          (mt) =>
            `| ${mt.label} | ${mt.current}${mt.unit} | ${mt.previous}${mt.unit} | ${mt.delta >= 0 ? `+${mt.delta}` : mt.delta}${mt.unit} | ${mt.percentChange !== null ? `${mt.percentChange}%` : 'N/A'} |`
        )
        .join('\n');
      return {
        recordType: 'monthly_comparison',
        route: '/analytics',
        message:
          `### Month-over-Month Operational Comparison (${bi.scope} scope)\n` +
          (mom.isPartialMonth ? `- **Comparison Notice**: **Partial-month comparison** (${mom.partialMonthNotice})\n` : '') +
          `- **Windows**: **${dr.currentMonth.label}** (${dr.currentMonth.start}..${dr.currentMonth.end}) vs **${dr.previousMonth.label}** (${dr.previousMonth.start}..${dr.previousMonth.end})\n` +
          `- **Methodology**: ${mom.methodology}\n\n` +
          `| Metric | ${dr.currentMonth.label} | ${dr.previousMonth.label} | Delta | % Change |\n|---|---|---|---|---|\n${rows}\n\n` +
          `**AI Interpretation:** ${bi.aiInterpretations.executiveSummary}`,
        record: { monthOverMonth: mom, aiInterpretations: bi.aiInterpretations }
      };
    }
  });

  registry.registerTool({
    name: 'get_team_productivity',
    module: 'analytics',
    label: 'Analyze Team Productivity & Overdue Rates',
    description: 'Rank teams in authorized scope by completion rate, overdue task percentage, active hours, and associated incidents.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string' }
      }
    },
    async prepare({ promptText, args, data }) {
      const department = args.department || resolveDepartment(promptText, data) || null;
      return {
        actionLabel: 'Team Productivity Analysis',
        summary: `Evaluate team productivity and overdue percentages${department ? ` in ${department}` : ''}`,
        args: { department }
      };
    },
    async execute({ args, user }) {
      const bi = await intelligenceService.getBusinessIntelligence(user, { department: args.department || null });
      const teams = bi.calculatedMetrics.teamProductivity || [];
      const rows = teams
        .map(
          (t) =>
            `| ${t.name} | ${t.department} | ${t.completedTasks}/${t.totalTasks} (${t.completionRate}%) | ${t.overdueTasks} (${t.overdueRate}%) | ${t.estimatedHours}h | ${t.associatedIncidents} |`
        )
        .join('\n');
      return {
        recordType: 'team_productivity',
        route: '/analytics',
        message:
          `### Team Productivity & Overdue Analysis (${bi.scope} scope)\n` +
          (bi.calculatedMetrics.topPerformingTeam
            ? `- **Top Performing Team**: **${bi.calculatedMetrics.topPerformingTeam.name}** (${bi.calculatedMetrics.topPerformingTeam.completionRate}% completion)\n`
            : '') +
          (bi.calculatedMetrics.highestOverdueTeam
            ? `- **Highest Overdue % Team**: **${bi.calculatedMetrics.highestOverdueTeam.name}** (${bi.calculatedMetrics.highestOverdueTeam.overdueRate}% overdue)\n`
            : '') +
          (rows
            ? `\n| Team | Department | Completed (Rate) | Overdue (Rate) | Active Est. Hours | Incidents |\n|---|---|---|---|---|---|\n${rows}`
            : '\nNo teams with assigned tasks found in your authorized scope.'),
        record: {
          teams,
          topPerformingTeam: bi.calculatedMetrics.topPerformingTeam,
          highestOverdueTeam: bi.calculatedMetrics.highestOverdueTeam
        }
      };
    }
  });

  registry.registerTool({
    name: 'get_operational_risks',
    module: 'analytics',
    label: 'Identify Operational Risks & Bottlenecks',
    description: 'Synthesize cross-module operational risks from incident SLAs, overdue tasks, workload imbalances, recurring incidents, and compliance gaps.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string' }
      }
    },
    async prepare({ promptText, args, data }) {
      const department = args.department || resolveDepartment(promptText, data) || null;
      return {
        actionLabel: 'Operational Risk Summary',
        summary: `Evaluate operational risks and bottlenecks${department ? ` in ${department}` : ''}`,
        args: { department }
      };
    },
    async execute({ args, user }) {
      const bi = await intelligenceService.getBusinessIntelligence(user, { department: args.department || null });
      const m = bi.calculatedMetrics;
      const riskLines = (m.operationalRisks || [])
        .map((r) => `- **[${String(r.severity).toUpperCase()}] ${r.title}** — ${r.detail}`)
        .join('\n');
      return {
        recordType: 'operational_risks',
        route: '/analytics',
        message:
          `### Measured Operational Risks (${bi.scope} scope)\n` +
          (riskLines || '- No critical operational risks detected in current records.') +
          `\n\n- **Overdue Active Tasks**: ${m.overdueTasks}/${m.totalTasks} · **SLA Breached Incidents**: ${m.incidentAnalytics.slaBreachedCount} · **Approaching SLA**: ${m.incidentAnalytics.slaApproachingCount}` +
          `\n- **Meetings Note**: ${m.meetingInsights.attendanceNote}\n\n` +
          `**AI Recommendations:**\n${bi.aiInterpretations.recommendations.map((r) => `- ${r}`).join('\n')}`,
        record: {
          operationalRisks: m.operationalRisks,
          incidentAnalytics: m.incidentAnalytics,
          meetingInsights: m.meetingInsights,
          aiInterpretations: bi.aiInterpretations
        }
      };
    }
  });

  registry.registerTool({
    name: 'escalate_unresolved_critical_incidents',
    module: 'incidents',
    label: 'Escalate Unresolved Critical Incidents',
    description: 'Identify all unresolved critical incidents in authorized scope, escalate qualifying ones, notify management, and handle partial failures.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string' },
        reason: { type: 'string' }
      }
    },
    async prepare({ promptText, args, user, data }) {
      const department = args.department || resolveDepartment(promptText, data) || null;
      const incidents = await incidentService.listIncidents(
        {
          severity: 'critical',
          ...(department ? { department } : {})
        },
        user
      );
      const unresolved = incidents.filter(
        (i) => i.status !== 'resolved' && !['resolved', 'closed'].includes(String(i.lifecycleStatus || '').toLowerCase())
      );

      if (unresolved.length === 0) {
        return {
          actionLabel: 'Escalate Unresolved Critical Incidents',
          requiresConfirmation: false,
          summary: 'No unresolved critical incidents found in your authorized scope.',
          args: { incidentIds: [], department }
        };
      }

      const reason = args.reason || 'Bulk escalation of unresolved critical incidents';
      return {
        actionLabel: 'Escalate Unresolved Critical Incidents',
        isBulk: unresolved.length > 1,
        affectedCount: unresolved.length,
        summary: `Escalate **${unresolved.length}** unresolved critical incident(s)${department ? ` in ${department}` : ''}: ${unresolved.slice(0, 5).map((i) => `#${i.id} "${i.title}"`).join(', ')}.`,
        reasoning: `Identified ${unresolved.length} unresolved critical incident(s) requiring escalation.`,
        warnings: unresolved.length > 1 ? [`Bulk escalation: updates ${unresolved.length} critical incidents and notifies management.`] : [],
        args: {
          incidentIds: unresolved.map((i) => String(i.id)),
          department,
          reason
        }
      };
    },
    async execute({ args, user }) {
      const ids = Array.isArray(args.incidentIds) ? args.incidentIds : [];
      if (ids.length === 0) {
        return {
          recordType: 'incidents',
          route: '/alerts',
          message: 'No unresolved critical incidents required escalation in your authorized scope.',
          record: []
        };
      }

      const escalated = [];
      const failed = [];
      for (const id of ids) {
        try {
          const updated = await incidentService.escalateIncident(String(id), { reason: args.reason }, user);
          escalated.push(updated);
        } catch (err) {
          failed.push({ id, error: err.message });
        }
      }

      if (escalated.length === 0) {
        throw new Error(`Failed to escalate critical incidents: ${failed[0]?.error || 'unknown error'}`);
      }

      const lines = escalated.map(
        (inc) => `- #${inc.id} **${inc.title}** → **L${inc.escalationLevel}** (Owner: ${inc.escalationOwnerName || 'Management'})`
      );
      const warnings = failed.length > 0
        ? [`${failed.length} incident(s) failed to escalate: ${failed.map((f) => `#${f.id} (${f.error})`).join('; ')}`]
        : [];

      return {
        recordType: 'incidents',
        recordId: escalated[0]?.id || null,
        route: '/alerts',
        partialFailure: failed.length > 0,
        warnings,
        message:
          `Escalated **${escalated.length} of ${ids.length}** unresolved critical incident(s):\n` +
          lines.join('\n'),
        record: escalated
      };
    }
  });
}

module.exports = { registerIncidentAndIntelligenceTools };
