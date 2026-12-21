const meetingService = require('../../meetingService');
const meetBackfillService = require('../../meetBackfillService');
const taskService = require('../../taskService');
const notificationService = require('../../notificationService');
const meetingIntelligenceService = require('../meetingIntelligenceService');
const scopedContextService = require('../scopedContextService');
const {
  resolveDateISO,
  resolveTimeWindow,
  resolveMeeting,
  resolveAlert,
  resolveEmployee,
  resolveMultipleEmployees,
  resolveRelevantManagers
} = require('../nlEntityResolver');

function registerMeetingAlertExtendedTools(registry) {
  // ==================== MEETING SEARCH, COMPLETION, TRANSCRIPTS & MEET BACKFILL ====================
  registry.registerTool({
    name: 'search_meetings',
    module: 'meetings',
    label: 'Search & Filter Meetings',
    description: 'Search meetings in authorized scope by date, status, participant, or keyword.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Optional ISO date filter (YYYY-MM-DD)' },
        status: { type: 'string', enum: ['scheduled', 'completed', 'cancelled', 'all'], description: 'Meeting status filter' },
        query: { type: 'string', description: 'Keyword or title search text' },
        participantIds: { type: 'array', items: { type: 'string' }, description: 'Optional participant user IDs filter' }
      }
    },
    async prepare({ promptText, args, data, memoryContext }) {
      const lower = String(promptText || '').toLowerCase();
      const d = args.date ? { explicit: true, date: args.date } : resolveDateISO(promptText, { defaultOffsetDays: null });
      const status =
        args.status ||
        (/\bscheduled\b/.test(lower)
          ? 'scheduled'
          : /\bcompleted\b/.test(lower)
            ? 'completed'
            : /\bcancelled\b/.test(lower)
              ? 'cancelled'
              : null);
      const people = resolveMultipleEmployees(promptText, data.employees, memoryContext);
      return {
        actionLabel: 'Search Meetings',
        summary: 'Search meetings in authorized scope',
        args: {
          date: d.explicit ? d.date : null,
          status,
          participantIds: people.map((p) => String(p.userId)),
          query: args.query || ''
        }
      };
    },
    async execute({ args, user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      let list = [...(scoped.meetings || [])];
      if (args.date) {
        list = list.filter((m) => String(m.date).startsWith(args.date));
      }
      if (args.status) {
        list = list.filter((m) => String(m.status).toLowerCase() === String(args.status).toLowerCase());
      }
      if (Array.isArray(args.participantIds) && args.participantIds.length > 0) {
        const set = new Set(args.participantIds.map(String));
        list = list.filter(
          (m) => set.has(String(m.organizer)) || (m.participants || []).some((p) => set.has(String(p)))
        );
      }
      if (args.query) {
        const q = String(args.query).toLowerCase();
        list = list.filter((m) => `${m.title} ${m.description || ''} ${m.location || ''}`.toLowerCase().includes(q));
      }
      if (list.length === 0) {
        return {
          recordType: 'meetings',
          route: '/meetings',
          message: 'No meetings matched your filter criteria in your authorized scope.',
          record: []
        };
      }
      const rows = list
        .slice(0, 12)
        .map((m) => `| #${m.id} | ${m.title} | ${m.date} | ${m.startTime}–${m.endTime} | ${m.status} | ${m.meetingLink ? 'Meet Ready' : '—'} |`)
        .join('\n');
      return {
        recordType: 'meetings',
        route: '/meetings',
        message:
          `### Matching Meetings (${list.length})\n\n` +
          `| ID | Title | Date | Time | Status | Link |\n|---|---|---|---|---|---|\n${rows}`,
        record: list
      };
    }
  });

  registry.registerTool({
    name: 'complete_meeting',
    module: 'meetings',
    label: 'Complete Meeting & Save Notes',
    description: 'Mark a scheduled meeting as completed and optionally save meeting notes.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'ID of the meeting to mark completed' },
        notes: { type: 'string', description: 'Optional meeting notes or summary to save' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, user, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext, { user, data });
      if (!meeting) {
        throw new ClarificationError('Which meeting should be marked as completed? Specify its ID or title.', {
          toolName: 'complete_meeting',
          missingFields: ['meetingId']
        });
      }
      const notesMatch = String(promptText || '').match(/\bnotes?\s*[:—-]\s*(.+)$/i);
      const notes = args.notes || notesMatch?.[1]?.trim() || meeting.notes || '';
      return {
        actionLabel: 'Complete Meeting',
        summary: `Mark meeting #${meeting.id} ("${meeting.title}") as **completed**${notes ? ' and save meeting notes' : ''}.`,
        reasoning: `Matched meeting #${meeting.id} in scope.`,
        warnings: [],
        args: { meetingId: String(meeting.id), ...(notes ? { notes } : {}) }
      };
    },
    async execute({ args, user }) {
      const { meeting } = await meetingService.updateMeeting(
        String(args.meetingId),
        { status: 'completed', ...(args.notes ? { notes: args.notes } : {}) },
        user
      );
      return {
        recordType: 'meeting',
        recordId: meeting.id,
        route: '/meetings',
        message: `Meeting #${meeting.id} ("${meeting.title}") marked as **completed**.`,
        record: meeting
      };
    }
  });

  registry.registerTool({
    name: 'analyze_meeting_notes',
    module: 'meetings',
    label: 'Analyze Meeting Notes & Extract Action Items',
    description: 'Summarize meeting notes/transcript and extract structured action items.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'ID of the meeting whose notes should be analyzed' },
        transcriptText: { type: 'string', description: 'Optional raw meeting notes or transcript text to analyze' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, user, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext, { user, data }) ||
        data.meetings.find((m) => m.notes || m.status === 'completed');
      if (!meeting) {
        throw new ClarificationError('Which meeting’s notes or transcript should I analyze?', {
          toolName: 'analyze_meeting_notes',
          missingFields: ['meetingId']
        });
      }
      const transcriptMatch = String(promptText || '').match(/\b(?:transcript|notes)\s*[:—-]\s*(.+)$/i);
      return {
        actionLabel: 'Analyze Meeting Notes',
        summary: `Analyze notes for meeting #${meeting.id}`,
        args: {
          meetingId: String(meeting.id),
          transcriptText: args.transcriptText || transcriptMatch?.[1]?.trim() || meeting.notes || ''
        }
      };
    },
    async execute({ args, user }) {
      const intel = await meetingIntelligenceService.analyzeMeetingTranscript(
        String(args.meetingId),
        { transcriptText: args.transcriptText, saveToMeeting: true },
        user
      );
      const items = (intel.actionItems || [])
        .map((a) => `- **${a.title}** (Owner: ${a.ownerName}, Due: ${a.dueDate}, Priority: ${a.priority})`)
        .join('\n');
      return {
        recordType: 'meeting',
        recordId: String(args.meetingId),
        route: '/meetings',
        message:
          `### Meeting Intelligence Summary\n${intel.summary}\n\n` +
          `**Extracted Action Items (${(intel.actionItems || []).length}):**\n${items || '- None extracted.'}`,
        record: intel
      };
    }
  });

  registry.registerTool({
    name: 'update_meeting_action_item',
    module: 'meetings',
    label: 'Update Meeting Action Item Status',
    description: 'Mark a meeting action item as completed or pending.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'ID of the meeting' },
        itemId: { type: 'string', description: 'ID of the action item' },
        status: { type: 'string', enum: ['completed', 'pending'], description: 'New status for the action item' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, user, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext, { user, data }) ||
        data.meetings.find((m) => Array.isArray(m.actionItems) && m.actionItems.length > 0);
      if (!meeting || !Array.isArray(meeting.actionItems) || meeting.actionItems.length === 0) {
        throw new ClarificationError('Which meeting and action item would you like to update?', {
          toolName: 'update_meeting_action_item',
          missingFields: ['meetingId', 'itemId']
        });
      }
      const item =
        (args.itemId && meeting.actionItems.find((i) => String(i.id) === String(args.itemId))) ||
        meeting.actionItems.find((i) => i.status !== 'completed') ||
        meeting.actionItems[0];
      const status = args.status || (/\bpending|reopen\b/i.test(promptText) ? 'pending' : 'completed');
      return {
        actionLabel: 'Update Meeting Action Item',
        summary: `Mark action item **"${item.title}"** on meeting #${meeting.id} ("${meeting.title}") as **${status}**.`,
        reasoning: `Matched action item ${item.id} on meeting #${meeting.id}.`,
        warnings: [],
        args: { meetingId: String(meeting.id), itemId: String(item.id), status }
      };
    },
    async execute({ args, user }) {
      const item = await meetingIntelligenceService.updateActionItemStatus(
        String(args.meetingId),
        String(args.itemId),
        args.status,
        user
      );
      return {
        recordType: 'meeting',
        recordId: String(args.meetingId),
        route: '/meetings',
        message: `Action item "${item.title}" updated to **${item.status}**.`,
        record: item
      };
    }
  });

  registry.registerTool({
    name: 'convert_meeting_actions_to_tasks',
    module: 'meetings',
    label: 'Convert Meeting Action Items to Tasks',
    description: 'Convert open action items from a meeting into tracked CentralOps tasks.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'ID of the meeting whose action items should be converted to tasks' },
        tasksToCreate: {
          type: 'array',
          description: 'Optional pre-selected list of action items to convert',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              assignedTo: { type: 'string' },
              priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] }
            }
          }
        }
      }
    },
    async prepare({ promptText, args, data, memoryContext, user, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext, { user, data }) ||
        data.meetings.find((m) => (m.actionItems || []).some((i) => i.status !== 'completed'));
      if (!meeting) {
        throw new ClarificationError('Which meeting’s action items should be converted into tasks?', {
          toolName: 'convert_meeting_actions_to_tasks',
          missingFields: ['meetingId']
        });
      }
      const openItems = (meeting.actionItems || []).filter((i) => i.status !== 'completed');
      if (openItems.length === 0) {
        const err = new Error(`Meeting #${meeting.id} ("${meeting.title}") has no open action items to convert.`);
        err.statusCode = 400;
        throw err;
      }
      const fallbackAssignee = meeting.organizer || data.employees[0]?.userId || user.id;
      const tasksToCreate = openItems.map((item) => ({
        actionItemId: item.id,
        title: item.title,
        description: `Converted from meeting #${meeting.id}: ${meeting.title}`,
        assignedTo: String(item.ownerUserId || fallbackAssignee),
        priority: ['low', 'medium', 'high', 'critical'].includes(item.priority) ? item.priority : 'medium',
        deadline: item.dueDate ? `${String(item.dueDate).slice(0, 10)}T17:00:00.000Z` : `${meeting.date}T17:00:00.000Z`,
        estimatedHours: 6
      }));
      return {
        actionLabel: 'Convert Action Items to Tasks',
        isBulk: tasksToCreate.length > 1,
        affectedCount: tasksToCreate.length,
        summary: `Convert **${tasksToCreate.length}** open action item(s) from meeting #${meeting.id} ("${meeting.title}") into CentralOps tasks.`,
        reasoning: 'Creates tracked tasks and marks converted meeting action items as completed.',
        warnings: tasksToCreate.length > 1 ? [`Creates ${tasksToCreate.length} tasks in CentralOps.`] : [],
        args: { meetingId: String(meeting.id), tasksToCreate }
      };
    },
    async execute({ args, user }) {
      const created = [];
      for (const item of args.tasksToCreate || []) {
        const task = await taskService.createTask(
          {
            title: item.title,
            description: item.description,
            assignedTo: item.assignedTo,
            priority: item.priority,
            deadline: item.deadline,
            estimatedHours: item.estimatedHours
          },
          user.id
        );
        if (item.actionItemId) {
          await meetingIntelligenceService
            .updateActionItemStatus(String(args.meetingId), String(item.actionItemId), 'completed', user)
            .catch(() => {});
        }
        created.push(task);
      }
      return {
        recordType: 'tasks',
        recordId: created[0]?.id || null,
        route: '/tasks',
        message: `Converted **${created.length}** meeting action item(s) into tracked tasks.`,
        record: created
      };
    }
  });

  registry.registerTool({
    name: 'backfill_google_meet_links',
    module: 'meetings',
    label: 'Backfill Google Meet Links',
    description: 'Generate missing Google Meet links and Calendar events for eligible scheduled meetings (Admin only).',
    allowedRoles: ['admin'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    timeoutMs: 30000,
    parameters: {
      type: 'object',
      properties: {
        dryRun: { type: 'boolean', description: 'If true, preview eligible meetings without creating Meet links' }
      }
    },
    async prepare() {
      const dry = await meetBackfillService.backfillScheduledMeetings({ dryRun: true, logger: { log: () => {}, warn: () => {}, error: () => {} } });
      return {
        actionLabel: 'Backfill Google Meet Links',
        isBulk: dry.eligible > 1,
        affectedCount: Math.max(1, dry.eligible),
        summary: `Run Google Meet backfill across **${dry.eligible}** eligible scheduled meeting(s) (${dry.alreadyLinked} already linked).`,
        reasoning: 'Uses meetBackfillService with idempotent sync keys.',
        warnings: dry.eligible === 0 ? ['All eligible scheduled meetings already have Google Meet links.'] : [],
        args: {}
      };
    },
    async execute() {
      const result = await meetBackfillService.backfillScheduledMeetings({
        dryRun: false,
        logger: { log: () => {}, warn: () => {}, error: () => {} }
      });
      return {
        recordType: 'meetings',
        route: '/meetings',
        message: `Google Meet backfill finished: **${result.updated}** updated, **${result.alreadyLinked}** already linked, **${result.failed}** failed.`,
        record: result
      };
    }
  });

  // ==================== ALERTS SEARCH & TARGETED NOTIFICATIONS ====================
  registry.registerTool({
    name: 'search_alerts',
    module: 'alerts',
    label: 'Search Alerts, Incidents & Announcements',
    description: 'Filter active/resolved alerts, incident reports, and announcements in your authorized scope.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['alert', 'incident', 'announcement', 'all'], description: 'Filter by alert category' },
        status: { type: 'string', enum: ['active', 'open', 'acknowledged', 'resolved', 'all'], description: 'Filter by lifecycle status' },
        severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'], description: 'Filter by severity level' },
        unackOnly: { type: 'boolean', description: 'If true, return only unacknowledged records' }
      }
    },
    async prepare({ promptText, args }) {
      const lower = String(promptText || '').toLowerCase();
      const type =
        args.type ||
        (/\bincidents?\b/.test(lower)
          ? 'INCIDENT_REPORT'
          : /\bannouncements?\b/.test(lower)
            ? 'INTERNAL_ANNOUNCEMENT'
            : null);
      const status =
        args.status ||
        (/\bunresolved\b|\bopen\b/.test(lower)
          ? 'unresolved'
          : /\bresolved\b/.test(lower)
            ? 'resolved'
            : /\bactive\b/.test(lower)
              ? 'active'
              : null);
      const severity =
        args.severity ||
        (/\bcritical\b/.test(lower)
          ? 'critical'
          : /\bhigh\b/.test(lower)
            ? 'high'
            : /\bmedium\b/.test(lower)
              ? 'medium'
              : /\blow\b/.test(lower)
                ? 'low'
                : null);
      const unackOnly = /\bunacknowledged\b/.test(lower);
      return {
        actionLabel: 'Search Alerts & Incidents',
        summary: 'Search alerts, incidents, and announcements',
        args: { type, status, severity, unackOnly }
      };
    },
    async execute({ args, user, data }) {
      const scoped = data || (await scopedContextService.loadScopedWorkspaceData(user));
      let list = [...(scoped.alerts || [])];
      if (args.type) list = list.filter((a) => a.type === args.type);
      if (args.status === 'unresolved') {
        list = list.filter(
          (a) => a.status !== 'resolved' && !['resolved', 'closed'].includes(String(a.lifecycleStatus || '').toLowerCase())
        );
      } else if (args.status) {
        list = list.filter((a) => a.status === args.status);
      }
      if (args.severity) list = list.filter((a) => String(a.severity || '').toLowerCase() === String(args.severity).toLowerCase());
      if (args.unackOnly) list = list.filter((a) => !a.acknowledged);
      if (list.length === 0) {
        return {
          recordType: 'alerts',
          route: '/alerts',
          message: 'No alerts, incidents, or announcements matched your filter in your scope.',
          record: []
        };
      }
      const rows = list
        .slice(0, 12)
        .map((a) => `| #${a.id} | ${a.type} | ${a.severity} | ${a.title} | ${a.status}${a.acknowledged ? ' (Ack)' : ''} |`)
        .join('\n');
      return {
        recordType: 'alerts',
        route: '/alerts',
        message:
          `### Matching Alerts & Incidents (${list.length})\n\n` +
          `| ID | Type | Severity | Title | Status |\n|---|---|---|---|---|\n${rows}`,
        record: list
      };
    }
  });

  registry.registerTool({
    name: 'notify_users',
    module: 'notifications',
    label: 'Send Targeted Notifications',
    description: 'Send direct notifications to specific employees or relevant department/project managers.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Optional department name whose members or managers should be notified' },
        userIds: { type: 'array', items: { type: 'string' }, description: 'Specific user IDs to notify' },
        title: { type: 'string', description: 'Optional notification title' },
        message: { type: 'string', description: 'Notification message body' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, priorPreparedSteps, priorImmediateOutputs = [], ClarificationError }) {
      const lastIncident = [...(priorPreparedSteps || [])]
        .reverse()
        .find((s) => ['create_incident', 'create_alert', 'create_announcement'].includes(s.toolName));
      const priorSlaOutput = [...(priorImmediateOutputs || [])]
        .reverse()
        .find((o) => o?.recordType === 'incident_sla' && o?.record);
      const priorTasksOutput = [...(priorImmediateOutputs || [])]
        .reverse()
        .find((o) => o?.recordType === 'tasks' && Array.isArray(o?.record));
      const fallbackDept = lastIncident?.args?.department || null;

      let recipients = [];
      let derivedTitle = null;
      let derivedMessage = null;
      if (Array.isArray(args.userIds) && args.userIds.length > 0) {
        const set = new Set(args.userIds.map(String));
        recipients = (data.employees || []).filter((e) => e.status !== 'inactive' && set.has(String(e.userId)));
      } else if (priorTasksOutput?.record) {
        const matchedTasks = priorTasksOutput.record;
        if (matchedTasks.length === 0) {
          return { skipConfirmationProposal: true };
        }
        const assigneeIds = new Set(matchedTasks.map((t) => t.assignedTo).filter(Boolean).map(String));
        recipients = (data.employees || []).filter((e) => e.status !== 'inactive' && assigneeIds.has(String(e.userId)));
        if (recipients.length === 0) {
          throw new ClarificationError(
            `Found ${matchedTasks.length} matching task(s), but none have an active assigned employee to notify.`,
            { toolName: 'notify_users', missingFields: ['recipients'] }
          );
        }
        const taskLabels = matchedTasks.slice(0, 6).map((t) => `#${t.id} ${t.title}`).join('; ');
        derivedTitle = `Overdue Task Reminder (${matchedTasks.length} task${matchedTasks.length > 1 ? 's' : ''})`;
        derivedMessage = `Please review and update your pending/overdue task(s): ${taskLabels}`;
      } else if (priorSlaOutput?.record) {
        const sla = priorSlaOutput.record;
        const lower = String(promptText || '').toLowerCase();
        const includeBreached = /\b(breach|breached|overdue)\b/.test(lower);
        const includeApproaching = /\b(approach|approaching|near|deadline|risk|at[- ]risk)\b/.test(lower) || !includeBreached;
        const matchedIncidents = [
          ...(includeApproaching ? sla.approachingBreach || [] : []),
          ...(includeBreached ? sla.breached || [] : [])
        ];
        if (matchedIncidents.length === 0) {
          return { skipConfirmationProposal: true };
        }
        const mgrIds = new Set(matchedIncidents.map((i) => i.responsibleManagerId).filter(Boolean).map(String));
        recipients = (data.employees || []).filter((e) => e.status !== 'inactive' && mgrIds.has(String(e.userId)));
        if (recipients.length === 0) {
          throw new ClarificationError(
            `Found ${matchedIncidents.length} SLA-sensitive incident(s), but none currently have an assigned active responsible manager to notify.`,
            { toolName: 'notify_users', missingFields: ['recipients'] }
          );
        }
        const incLabels = matchedIncidents.map((i) => `#${i.id} ${i.title} (${i.sla?.resolutionRemainingHuman || i.sla?.overallSlaStatus})`).join('; ');
        derivedTitle = `Incident SLA Alert: ${matchedIncidents.length} critical incident(s) requiring attention`;
        derivedMessage = `SLA-sensitive incidents: ${incLabels}`;
      } else {
        recipients = resolveRelevantManagers(promptText, data, { fallbackDepartment: fallbackDept });
        if (recipients.length === 0 && memoryContext?.lastAlertIds?.length) {
          const alert = resolveAlert('that alert', data.alerts, memoryContext);
          if (alert?.userId) {
            const emp = (data.employees || []).find((e) => e.status !== 'inactive' && String(e.userId) === String(alert.userId));
            if (emp) recipients = [emp];
          }
        }
      }

      // Deduplicate active recipient userIds
      const seenUserIds = new Set();
      recipients = recipients.filter((r) => {
        const uid = String(r.userId);
        if (seenUserIds.has(uid)) return false;
        seenUserIds.add(uid);
        return true;
      });

      if (recipients.length === 0) {
        throw new ClarificationError('Which employee(s) or manager(s) should receive this notification?', {
          toolName: 'notify_users',
          missingFields: ['recipients']
        });
      }

      const aboutMatch = String(promptText || '').match(/\b(?:about|regarding|that|:)\s+(.+)$/i);
      const message =
        args.message ||
        derivedMessage ||
        aboutMatch?.[1]?.trim() ||
        (lastIncident ? `Action required on "${lastIncident.args?.title}": ${lastIncident.args?.message}` : String(promptText || '').trim());
      const title =
        args.title ||
        derivedTitle ||
        (lastIncident ? `Alert Notice: ${lastIncident.args?.title}` : 'Operations Notification');

      return {
        actionLabel: 'Send Targeted Notifications',
        isBulk: recipients.length > 1,
        affectedCount: recipients.length,
        summary: `Send notification **"${title.slice(0, 80)}"** to ${recipients.map((r) => r.name).join(', ')}.`,
        reasoning: `Resolved ${recipients.length} authorized recipient(s).`,
        warnings: recipients.length > 1 ? [`Sends notifications to ${recipients.length} users.`] : [],
        args: {
          userIds: recipients.map((r) => String(r.userId)),
          recipientNames: recipients.map((r) => r.name),
          title: title.slice(0, 120),
          message: message.slice(0, 1000)
        }
      };
    },
    async execute({ args, user }) {
      const created = await notificationService.createNotificationsForUsers(args.userIds, {
        type: 'info',
        category: 'operations',
        priority: 'high',
        title: args.title,
        message: `${args.message} (Sent by ${user.name})`
      });
      return {
        recordType: 'notifications',
        route: '/alerts',
        message: `Delivered **${created.length}** notification(s) to ${(args.recipientNames || args.userIds).join(', ')}.`,
        record: created
      };
    }
  });

  registry.registerTool({
    name: 'check_meeting_availability',
    module: 'meetings',
    label: 'Check Participant Availability & Calendar Conflicts',
    description: 'Check organizer and participant availability across CentralOps meetings and Google Calendar FreeBusy, and suggest open slots on conflict.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD' },
        startTime: { type: 'string', description: 'HH:MM' },
        endTime: { type: 'string', description: 'HH:MM' },
        participantIds: { type: 'array', items: { type: 'string' } },
        timeZone: { type: 'string' }
      },
      required: ['date']
    },
    async prepare({ promptText, args, data, memoryContext }) {
      const date = args.date || resolveDateISO(promptText, { defaultOffsetDays: 1 }).date;
      const tw =
        args.startTime && args.endTime
          ? { startTime: args.startTime, endTime: args.endTime }
          : resolveTimeWindow(promptText);
      const matched = resolveMultipleEmployees(promptText, data.employees, memoryContext);
      const participantIds =
        Array.isArray(args.participantIds) && args.participantIds.length > 0
          ? args.participantIds.map(String)
          : matched.map((e) => String(e.userId));
      return {
        actionLabel: 'Check Participant Availability',
        summary: `Check availability on ${date} (${tw.startTime}–${tw.endTime})`,
        args: {
          date,
          startTime: tw.startTime,
          endTime: tw.endTime,
          participantIds,
          ...(args.timeZone ? { timeZone: args.timeZone } : {})
        }
      };
    },
    async execute({ args, user }) {
      const res = await meetingService.checkParticipantAvailability(args, user);
      const conflictLines = (res.conflicts || []).map((c) => {
        const range = c.startTime
          ? `${c.startTime}–${c.endTime}`
          : `${c.localStart || String(c.start || '').slice(11, 16)}–${c.localEnd || String(c.end || '').slice(11, 16)}`;
        const src = c.source === 'google_calendar' ? 'Google Calendar' : 'CentralOps';
        return `- [${src}] **${c.title}** (${range})`;
      });
      const participantLines = (res.participantStatuses || []).map(
        (p) => `- **${p.name}** (${p.email || 'no email'}): **${p.statusLabel}** — ${p.verificationReason}`
      );
      const altLines = (res.suggestedAlternatives || [])
        .slice(0, 4)
        .map((s) => `- **${s.date} ${s.startTime}–${s.endTime}** (${s.timeZone}) — _${s.statusLabel}_`);
      const fbBadge = res.googleFreeBusy?.queried
        ? 'CentralOps + Google Calendar FreeBusy'
        : res.googleFreeBusy?.needsReauthorization
          ? 'CentralOps only — Google Calendar FreeBusy re-authorization required (missing calendar.events.freebusy scope)'
          : `CentralOps only — Google Calendar FreeBusy unverified (${res.googleFreeBusy?.reason || 'not connected'})`;

      return {
        recordType: 'availability',
        route: '/meetings',
        message:
          `### Participant Availability (${res.date} · ${res.startTime}–${res.endTime} ${res.timeZone})\n` +
          `- **Overall Status**: **${res.statusLabel}**\n` +
          `- **Verification Source**: ${fbBadge}\n` +
          (res.googleFreeBusy?.needsReauthorization
            ? `- **Action Required**: Re-authorize your Google Calendar account to grant \`calendar.events.freebusy\` permission.\n`
            : '') +
          (participantLines.length ? `\n**Participant Statuses:**\n${participantLines.join('\n')}\n` : '') +
          (conflictLines.length ? `\n**Conflicts:**\n${conflictLines.join('\n')}\n` : '') +
          (altLines.length ? `\n**Candidate Time Windows:**\n${altLines.join('\n')}` : ''),
        record: res
      };
    }
  });

  registry.registerTool({
    name: 'create_google_meet_link',
    module: 'meetings',
    label: 'Generate Google Meet Link',
    description: 'Create or retrieve a verified Google Meet conference link for an existing meeting or instant session.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, user, ClarificationError }) {
      let meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext, { user, data });

      if (!meeting) {
        const scheduledWithoutLink = (data.meetings || []).filter((m) => m.status === 'scheduled' && !m.meetingLink);
        const candidates = scheduledWithoutLink.length > 0 ? scheduledWithoutLink : (data.meetings || []).filter((m) => m.status === 'scheduled');
        if (candidates.length === 0) {
          throw new ClarificationError(
            'There are no scheduled meetings to attach a Google Meet link to. Would you like me to schedule a new meeting with Google Meet? Tell me the topic, date, and time.',
            { toolName: 'schedule_meeting', missingFields: ['title', 'date', 'startTime'] }
          );
        }
        const listStr = candidates.slice(0, 5).map((m) => `#${m.id} (${m.title} on ${m.date})`).join(', ');
        throw new ClarificationError(
          `Which meeting should I generate a Google Meet link for? Upcoming meetings: ${listStr}.`,
          { toolName: 'create_google_meet_link', missingFields: ['meetingId'] }
        );
      }

      return {
        actionLabel: 'Generate Google Meet Link',
        summary: `Generate and verify a Google Meet conference link for meeting #${meeting.id} ("${meeting.title}").`,
        reasoning: `Resolved meeting #${meeting.id}.`,
        warnings: [],
        args: { meetingId: String(meeting.id) }
      };
    },
    async execute({ args, user }) {
      const { meeting, warnings } = await meetingService.retryCalendarSync(String(args.meetingId), user);
      if (!meeting.meetingLink) {
        return {
          recordType: 'meeting',
          recordId: meeting.id,
          route: '/meetings',
          message: `Google Calendar sync attempted for meeting #${meeting.id} ("${meeting.title}"), but no Google Meet link was returned. Sync status: ${meeting.syncStatus}. ${warnings?.[0] || 'Check Google Calendar OAuth connection in Meetings.'}`,
          warnings,
          record: meeting
        };
      }
      return {
        recordType: 'meeting',
        recordId: meeting.id,
        route: '/meetings',
        message: `Google Meet link verified for meeting #${meeting.id} ("${meeting.title}"): ${meeting.meetingLink}`,
        warnings,
        record: meeting
      };
    }
  });

  registry.registerTool({
    name: 'update_meeting_participants',
    module: 'meetings',
    label: 'Update Meeting Participants',
    description: 'Add or remove participants (internal employees or external emails) on an existing meeting and sync Google Calendar.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string' },
        addUserIds: { type: 'array', items: { type: 'string' } },
        removeUserIds: { type: 'array', items: { type: 'string' } },
        addEmails: { type: 'array', items: { type: 'string' } }
      },
      required: ['meetingId']
    },
    async prepare({ promptText, args, data, memoryContext, user, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext, { user, data });
      if (!meeting) {
        throw new ClarificationError('Which meeting should I update participants for? Specify its ID or title.', {
          toolName: 'update_meeting_participants',
          missingFields: ['meetingId']
        });
      }

      const lower = String(promptText || '').toLowerCase();
      const addUserIds = Array.isArray(args.addUserIds) ? [...args.addUserIds] : [];
      const removeUserIds = Array.isArray(args.removeUserIds) ? [...args.removeUserIds] : [];
      const addEmails = Array.isArray(args.addEmails) ? [...args.addEmails] : [];

      if (addUserIds.length === 0 && removeUserIds.length === 0) {
        const isRemove = /\bremove\b|\bdrop\b|\buninvite\b/.test(lower);
        const ordMap = { first: 0, '1st': 0, second: 1, '2nd': 1, third: 2, '3rd': 2, fourth: 3, '4th': 3 };
        const ordMatch = lower.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th)\s+participant\b/);
        if (isRemove && ordMatch && Array.isArray(meeting.participants)) {
          const targetId = meeting.participants[ordMap[ordMatch[1]]];
          if (targetId) removeUserIds.push(String(targetId));
        } else {
          const emp = resolveEmployee(promptText, data.employees || [], memoryContext);
          if (emp.employee) {
            if (isRemove) removeUserIds.push(String(emp.employee.userId));
            else addUserIds.push(String(emp.employee.userId));
          }
        }
      }

      if (addEmails.length === 0) {
        const emailMatches = String(promptText || '').match(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi) || [];
        addEmails.push(...emailMatches);
      }

      if (addUserIds.length === 0 && removeUserIds.length === 0 && addEmails.length === 0) {
        throw new ClarificationError(
          `Which participant should I add or remove from meeting #${meeting.id} ("${meeting.title}")?`,
          { toolName: 'update_meeting_participants', missingFields: ['participants'], draftArgs: { meetingId: String(meeting.id) } }
        );
      }

      const addNames = addUserIds.map((id) => data.employeeNameByUserId.get(String(id)) || id);
      const remNames = removeUserIds.map((id) => data.employeeNameByUserId.get(String(id)) || id);
      const descParts = [];
      if (addNames.length) descParts.push(`add ${addNames.join(', ')}`);
      if (addEmails.length) descParts.push(`invite ${addEmails.join(', ')}`);
      if (remNames.length) descParts.push(`remove ${remNames.join(', ')}`);

      return {
        actionLabel: 'Update Meeting Participants',
        summary: `Update meeting #${meeting.id} ("${meeting.title}"): ${descParts.join('; ')} and sync Google Calendar.`,
        reasoning: `Resolved meeting #${meeting.id} and participant changes.`,
        warnings: [],
        args: { meetingId: String(meeting.id), addUserIds, removeUserIds, addEmails }
      };
    },
    async execute({ args, user }) {
      const res = await meetingService.updateMeetingParticipants(
        String(args.meetingId),
        {
          addUserIds: args.addUserIds || [],
          removeUserIds: args.removeUserIds || [],
          addEmails: args.addEmails || []
        },
        user
      );
      return {
        recordType: 'meeting',
        recordId: res.meeting.id,
        route: '/meetings',
        message: `Updated participants for meeting #${res.meeting.id} ("${res.meeting.title}") (Sync: ${res.meeting.syncStatus}).`,
        warnings: res.warnings || [],
        record: res.meeting
      };
    }
  });

  registry.registerTool({
    name: 'verify_meeting_sync',
    module: 'meetings',
    label: 'Verify Meeting CentralOps & Google Calendar Sync',
    description: 'Verify that a meeting exists in both CentralOps and Google Calendar and inspect its Google Meet link status.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string' }
      },
      required: ['meetingId']
    },
    async prepare({ promptText, args, data, memoryContext, user, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext, { user, data });
      if (!meeting) {
        throw new ClarificationError('Which meeting should I verify in CentralOps and Google Calendar?', {
          toolName: 'verify_meeting_sync',
          missingFields: ['meetingId']
        });
      }
      return {
        actionLabel: 'Verify Meeting Sync',
        summary: `Verify meeting #${meeting.id} ("${meeting.title}") across CentralOps and Google Calendar`,
        args: { meetingId: String(meeting.id) }
      };
    },
    async execute({ args, user }) {
      const v = await meetingService.verifyMeetingSync(String(args.meetingId), user);
      return {
        recordType: 'meeting_verification',
        recordId: v.meetingId,
        route: '/meetings',
        message:
          `### Sync Verification: Meeting #${v.meetingId} — **${v.title}**\n` +
          `- **CentralOps Record**: Present (${v.date} ${v.startTime}–${v.endTime})\n` +
          `- **Google Calendar Event**: ${v.existsInGoogleCalendar ? `Verified (${v.googleEventId})` : `Not verified (${v.reason || v.syncStatus})`}\n` +
          `- **Google Meet Link**: ${v.meetUrl || 'Not generated'} (Status: \`${v.meetStatus}\`)`,
        record: v
      };
    }
  });

  registry.registerTool({
    name: 'sync_google_calendar_events',
    module: 'meetings',
    label: 'Two-Way Google Calendar Sync',
    description: 'Pull incremental changes from connected Google Calendar into CentralOps using sync tokens.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        forceFullSync: { type: 'boolean', description: 'Whether to force a full calendar sync if sync token is stale' }
      }
    },
    async execute({ user }) {
      const res = await meetingService.syncFromGoogleCalendar(user.id);
      return {
        recordType: 'google_sync',
        route: '/meetings',
        message:
          `### Two-Way Google Calendar Sync Completed\n` +
          `- **Changes Reconciled**: ${res.syncedCount} (${res.updatedMeetings.length} updated, ${res.cancelledMeetings.length} cancelled)\n` +
          `- **Sync Mode**: ${res.fullSyncPerformed ? 'Full sync (sync token initialized)' : 'Incremental sync token'}` +
          (res.recoveredFromExpiredSyncToken ? ' (recovered from expired sync token)' : ''),
        record: res
      };
    }
  });
}

module.exports = { registerMeetingAlertExtendedTools };
