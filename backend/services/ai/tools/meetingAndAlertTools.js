const meetingService = require('../../meetingService');
const googleCalendarService = require('../../googleCalendarService');
const alertService = require('../../alertService');
const { incidentService, SEVERITY_LEVELS } = require('../../incidentService');
const meetingIntelligenceService = require('../meetingIntelligenceService');
const predictiveAlertService = require('../predictiveAlertService');
const {
  resolveDateISO,
  resolveTimeWindow,
  resolveDepartment,
  resolveMultipleEmployees,
  resolveMeeting,
  resolveAlert
} = require('../nlEntityResolver');

function extractAlertTitleAndMessage(promptText, args, nounRegex) {
  if (args?.title && args?.message) {
    return { title: String(args.title).trim(), message: String(args.message).trim() };
  }
  const cleaned = String(args?.message || args?.title || promptText || '')
    .replace(nounRegex, '')
    .trim();
  if (!cleaned) return { title: '', message: '' };
  const parts = cleaned.split(/\s*[:—-]\s*/);
  const title = (args?.title || parts[0] || cleaned).trim().slice(0, 100);
  const message = (args?.message || cleaned).trim();
  return { title, message };
}

function registerMeetingAndAlertTools(registry) {
  // ==================== MEETING & GOOGLE CALENDAR TOOLS ====================
  registry.registerTool({
    name: 'schedule_meeting',
    module: 'meetings',
    label: 'Schedule Meeting',
    description: 'Schedule a meeting with automatic Google Calendar event sync and unique Google Meet link generation.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        startTime: { type: 'string', description: 'HH:MM' },
        endTime: { type: 'string', description: 'HH:MM' },
        location: { type: 'string' },
        participants: { type: 'array', items: { type: 'string' } },
        syncWithGoogle: { type: 'boolean' },
        generateMeet: { type: 'boolean' },
        recurrence: { type: 'object' }
      },
      required: ['title', 'date', 'startTime', 'endTime']
    },
    async prepare({ promptText, args, user, data, memoryContext, ClarificationError }) {
      const invitees = await meetingService.getEligibleInvitees(user);
      let selected = [];

      if (Array.isArray(args.participants) && args.participants.length > 0) {
        const idSet = new Set(args.participants.map(String));
        selected = invitees.filter((e) => idSet.has(String(e.userId)) || idSet.has(String(e.id)));
      }
      if (selected.length === 0) {
        const lowerP = String(promptText || '').toLowerCase();
        if (/\ball\s+managers?\b|\bwith\s+managers?\b/.test(lowerP)) {
          const users = data.users || [];
          const mgrUserIds = new Set(users.filter((u) => u.role === 'manager' && u.isActive !== false).map((u) => String(u.id)));
          selected = invitees.filter((e) => mgrUserIds.has(String(e.userId)) || /\bmanager\b/i.test(String(e.position || '')));
        } else {
          const byNames = resolveMultipleEmployees(promptText, invitees, memoryContext);
          const dept = resolveDepartment(promptText, data);
          if (byNames.length > 0 && dept) {
            const deptMembers = invitees.filter((e) => e.department === dept);
            const map = new Map();
            [...byNames, ...deptMembers].forEach((m) => map.set(String(m.userId), m));
            selected = Array.from(map.values());
          } else if (byNames.length > 0) {
            selected = byNames;
          } else if (dept) {
            const wantAll = /\b(all|entire|whole|every)\b/.test(lowerP);
            const deptMembers = invitees.filter((e) => e.department === dept);
            selected = wantAll ? deptMembers : deptMembers.slice(0, 6);
          } else {
            selected = invitees.slice(0, Math.min(3, invitees.length));
          }
        }
      }

      const externalEmailMatches = String(promptText || '').match(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi) || [];
      const knownEmails = new Set(invitees.map((e) => String(e.email || '').toLowerCase()));
      const externalAttendees = Array.from(
        new Set([
          ...(Array.isArray(args.externalEmails) ? args.externalEmails : []),
          ...externalEmailMatches
        ].map((e) => String(e).trim().toLowerCase()).filter((e) => e && !knownEmails.has(e)))
      );

      let date = args.date || resolveDateISO(promptText, { defaultOffsetDays: 1 }).date;
      const timeWindow =
        args.startTime && args.endTime && !args._requireDurationClarification
          ? { startTime: args.startTime, endTime: args.endTime, explicit: true, durationExplicit: true, durationMin: 60 }
          : resolveTimeWindow(promptText);
      let { startTime, endTime } = timeWindow;

      const existingSameDay = data.meetings.filter(
        (m) => String(m.date).startsWith(date) && m.status !== 'cancelled'
      );
      let conflicts = existingSameDay.filter((m) => m.startTime < endTime && m.endTime > startTime);
      let alternatives = [];
      let fbQueried = false;

      const warnings = [];
      let fbStatusLabel = null;
      try {
        const availability = await meetingService.checkParticipantAvailability(
          {
            date,
            startTime,
            endTime,
            participantIds: selected.map((s) => String(s.userId))
          },
          user
        );
        if (availability) {
          conflicts = availability.conflicts || conflicts;
          alternatives = availability.suggestedAlternatives || [];
          fbQueried = Boolean(availability.googleFreeBusy?.queried);
          fbStatusLabel = availability.statusLabel;
          if (availability.googleFreeBusy?.needsReauthorization) {
            warnings.push(
              'Google Calendar FreeBusy permission missing (calendar.events.freebusy): participant availability is Unknown / Not Verified. Re-authorize Google Calendar to verify external conflicts.'
            );
          } else if (availability.availabilityStatus === 'unknown_not_verified') {
            warnings.push(
              `Google Calendar availability is Unknown / Not Verified for one or more participants (${availability.googleFreeBusy?.reason || 'unverified'}).`
            );
          }
          // Intelligent best-slot selection when user didn't specify a fixed time and a conflict exists
          if (!timeWindow.explicit && !availability.available && alternatives.length > 0) {
            const best = alternatives[0];
            date = best.date || date;
            startTime = best.startTime || startTime;
            endTime = best.endTime || endTime;
            conflicts = [];
            warnings.push(`Auto-selected next conflict-free common slot: ${date} ${startTime}–${endTime} (${best.statusLabel || 'Available'}).`);
          }
        }
      } catch {
        // Fallback to local overlap check if availability lookup fails transiently
      }

      const cleanedTitle = String(args.title || promptText || '')
        .replace(/^(please\s+)?(schedule|book|set\s+up|create|arrange)\s+(a\s+)?(new\s+)?(weekly|daily|biweekly|recurring\s+)?(google\s+meet\s+)?(meeting|sync|call|review|standup)?\s*(?:with\s+(?:my\s+|the\s+)?[\w\s,&-]+?(?=\s+(?:tomorrow|today|next\s+week|on\s+\w+|at\s+\d|from\s+\d|to\s+|about\s+|for\s+|\d{4}-\d{2}-\d{2}|$)))?(?:\s+(?:to|about|for|on)\s+)?/i, '')
        .replace(/\b(every\s+(?:day|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|weekly|daily|biweekly|next\s+week|tomorrow|today|on\s+\w+|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|from\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s+to\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|\d{4}-\d{2}-\d{2}|for\s+\d+\s*(?:min|mins|minutes?|hrs?|hours?))\b/gi, '')
        .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '')
        .trim();

      if (!args.title && (!cleanedTitle || cleanedTitle.length < 2)) {
        throw new ClarificationError('What should the meeting be about?', {
          toolName: 'schedule_meeting',
          missingFields: ['title'],
          draftArgs: {
            date,
            startTime,
            endTime,
            durationExplicit: Boolean(timeWindow.durationExplicit || (args.startTime && args.endTime)),
            participants: selected.map((s) => String(s.userId)),
            _requireDurationClarification: !timeWindow.durationExplicit && !(args.startTime && args.endTime)
          }
        });
      }

      if (args._requireDurationClarification && !timeWindow.durationExplicit && !args._durationClarified) {
        throw new ClarificationError(
          `What duration would you like for **"${cleanedTitle}"** on ${date} at ${startTime}? (e.g., 30 minutes, 1 hour)`,
          {
            toolName: 'schedule_meeting',
            missingFields: ['duration'],
            draftArgs: {
              title: cleanedTitle.charAt(0).toUpperCase() + cleanedTitle.slice(1),
              date,
              startTime,
              participants: selected.map((s) => String(s.userId)),
              _requireDurationClarification: true
            }
          }
        );
      }

      const contentGenerationService = require('../contentGenerationService');
      const generatedMeeting = await contentGenerationService.generateMeetingContent({
        rawPrompt: promptText,
        topic: cleanedTitle,
        department: resolveDepartment(promptText, data),
        tone: args.tone || memoryContext?.workingState?.tone || 'standard',
        userProvidedTitle: args.title ? String(args.title).trim() : null,
        userProvidedDescription: args.description ? String(args.description).trim() : null
      });
      const title = generatedMeeting.title;
      const agenda = Array.isArray(args.agenda) && args.agenda.length > 0 ? args.agenda : generatedMeeting.agenda;

      // Detect recurring schedule ("weekly ... every Monday", "daily", "biweekly")
      const lowerPrompt = String(promptText || '').toLowerCase();
      let recurrence = args.recurrence || null;
      if (!recurrence && /\b(weekly|every\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week)|biweekly|daily|every\s+day)\b/.test(lowerPrompt)) {
        const countMatch = lowerPrompt.match(/\bfor\s+(\d{1,2})\s+(?:weeks?|days?|sessions?|occurrences?)\b/);
        if (/\bdaily\b|\bevery\s+day\b/.test(lowerPrompt)) {
          recurrence = { frequency: 'daily', intervalDays: 1, count: countMatch ? Math.min(12, Math.max(2, Number(countMatch[1]))) : 5 };
        } else if (/\bbiweekly\b|\bevery\s+other\s+week\b/.test(lowerPrompt)) {
          recurrence = { frequency: 'biweekly', intervalDays: 14, count: countMatch ? Math.min(12, Math.max(2, Number(countMatch[1]))) : 4 };
        } else {
          recurrence = { frequency: 'weekly', intervalDays: 7, count: countMatch ? Math.min(12, Math.max(2, Number(countMatch[1]))) : 4 };
        }
      }

      if (conflicts.length > 0) {
        const first = conflicts[0];
        const range = first.startTime
          ? `${first.startTime}-${first.endTime}`
          : `${first.localStart || String(first.start || '').slice(11, 16)}-${first.localEnd || String(first.end || '').slice(11, 16)}`;
        const sourceTag = first.source === 'google_calendar' ? 'Google Calendar FreeBusy' : 'CentralOps';
        const altMsg = alternatives[0]
          ? ` Suggested alternative: ${alternatives[0].date} ${alternatives[0].startTime}-${alternatives[0].endTime} (${alternatives[0].statusLabel || ''}).`
          : '';
        warnings.push(
          `Overlap warning (${sourceTag}): "${first.title}" runs ${range} on ${date}.${altMsg}`
        );
      }
      if (!args.participants?.length && resolveMultipleEmployees(promptText, invitees, memoryContext).length === 0 && !resolveDepartment(promptText, data) && selected.length > 0) {
        warnings.push('No specific attendees were named; selected initial eligible team members.');
      }

      const recurrenceDesc = recurrence
        ? ` (Recurring ${recurrence.frequency}: ${recurrence.count} occurrences starting ${date})`
        : '';

      return {
        actionLabel: recurrence ? 'Schedule Recurring Meeting Series' : 'Schedule Meeting',
        isBulk: Boolean(recurrence && recurrence.count > 1),
        affectedCount: recurrence ? recurrence.count : 1,
        summary: `Schedule "${title}" on ${date} (${startTime}–${endTime})${recurrenceDesc} with ${selected.map((s) => s.name).join(', ') || 'team'} (Google Calendar + Google Meet auto-sync).`,
        reasoning: `Selected ${selected.length} authorized team member(s) from your scheduling scope${fbStatusLabel ? ` (${fbStatusLabel})` : fbQueried ? ' and checked Google Calendar FreeBusy availability' : ''}.`,
        warnings,
        args: {
          title,
          description: generatedMeeting.description,
          agenda,
          date,
          startTime,
          endTime,
          location: args.location || 'Virtual',
          participants: selected.map((s) => String(s.userId)),
          participantNames: selected.map((s) => s.name),
          externalAttendees,
          syncWithGoogle: args.syncWithGoogle !== false,
          generateMeet: args.generateMeet !== false,
          ...(recurrence ? { recurrence } : {})
        }
      };
    },
    async execute({ args, user }) {
      if (args.recurrence && Number(args.recurrence.count) > 1) {
        const count = Math.min(12, Math.max(2, Number(args.recurrence.count)));
        const intervalDays = Math.max(1, Number(args.recurrence.intervalDays) || 7);
        const baseDate = new Date(`${args.date}T00:00:00Z`);
        const created = [];
        const failed = [];
        const allWarnings = [];

        for (let i = 0; i < count; i += 1) {
          const occDate = new Date(baseDate.getTime() + i * intervalDays * 24 * 3600 * 1000)
            .toISOString()
            .slice(0, 10);
          try {
            const { meeting, warnings } = await meetingService.createMeeting(
              {
                title: args.title,
                description: `${args.description || ''} [Recurring ${args.recurrence.frequency} #${i + 1}/${count}]`.trim(),
                date: occDate,
                startTime: args.startTime,
                endTime: args.endTime,
                location: args.location || 'Virtual',
                participants: Array.isArray(args.participants) ? args.participants : [],
                syncWithGoogle: args.syncWithGoogle !== false,
                generateMeet: args.generateMeet !== false
              },
              user
            );
            created.push(meeting);
            if (Array.isArray(warnings) && warnings.length) {
              allWarnings.push(...warnings.map((w) => `[${occDate}] ${w}`));
            }
          } catch (err) {
            failed.push({ date: occDate, error: err.message });
          }
        }

        if (created.length === 0) {
          throw new Error(`Failed to schedule recurring series "${args.title}": ${failed[0]?.error || 'unknown error'}`);
        }

        const lines = created.map(
          (m) => `- #${m.id} on **${m.date}** (${m.startTime}–${m.endTime}) — Sync: ${m.syncStatus}${m.meetingLink ? ` · [Meet](${m.meetingLink})` : ''}`
        );
        if (failed.length > 0) {
          allWarnings.push(`${failed.length} occurrence(s) failed: ${failed.map((f) => `${f.date} (${f.error})`).join('; ')}`);
        }

        return {
          recordType: 'meetings',
          recordId: created[0].id,
          route: '/meetings',
          partialFailure: failed.length > 0,
          message:
            `Scheduled **${created.length} of ${count}** recurring **${args.recurrence.frequency}** occurrences of **"${args.title}"**:\n` +
            lines.join('\n'),
          warnings: Array.from(new Set(allWarnings)),
          record: created
        };
      }

      const { meeting, warnings } = await meetingService.createMeeting(
        {
          title: args.title,
          description: args.description || '',
          date: args.date,
          startTime: args.startTime,
          endTime: args.endTime,
          location: args.location || 'Virtual',
          participants: Array.isArray(args.participants) ? args.participants : [],
          syncWithGoogle: args.syncWithGoogle !== false,
          generateMeet: args.generateMeet !== false
        },
        user
      );
      if (!meeting || !meeting.id) {
        throw new Error('Meeting service did not return a created meeting record.');
      }

      const meetNote = meeting.meetingLink ? ` Google Meet: ${meeting.meetingLink}` : '';
      return {
        recordType: 'meeting',
        recordId: meeting.id,
        route: '/meetings',
        message: `Meeting #${meeting.id} ("${meeting.title}") scheduled for ${meeting.date} at ${meeting.startTime}–${meeting.endTime}. Sync status: ${meeting.syncStatus}.${meetNote}`,
        warnings,
        record: meeting
      };
    }
  });

  registry.registerTool({
    name: 'reschedule_meeting',
    module: 'meetings',
    label: 'Reschedule / Update Meeting',
    description: 'Reschedule or update an existing meeting date, start/end time, title, or location and sync Google Calendar.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string' },
        date: { type: 'string' },
        startTime: { type: 'string' },
        endTime: { type: 'string' },
        title: { type: 'string' },
        location: { type: 'string' }
      },
      required: ['meetingId']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext);

      if (!meeting) {
        throw new ClarificationError(
          'Which meeting should I reschedule? Mention the meeting ID or title (e.g., `Reschedule meeting #4 to tomorrow at 15:00`).',
          { toolName: 'reschedule_meeting', missingFields: ['meetingId'], draftArgs: args }
        );
      }

      const updates = {};
      if (args.date) {
        updates.date = args.date;
      } else {
        const d = resolveDateISO(promptText, { defaultOffsetDays: null });
        if (d.explicit && d.date) updates.date = d.date;
      }

      if (args.startTime && args.endTime) {
        updates.startTime = args.startTime;
        updates.endTime = args.endTime;
      } else {
        const tw = resolveTimeWindow(promptText);
        if (tw.explicit) {
          updates.startTime = tw.startTime;
          updates.endTime = tw.endTime;
        } else if (tw.durationExplicit && meeting.startTime) {
          const [h, m] = String(meeting.startTime).split(':').map(Number);
          const total = Math.min(23 * 60 + 59, h * 60 + m + tw.durationMin);
          updates.startTime = meeting.startTime;
          updates.endTime = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
        }
      }

      if (args.title) updates.title = String(args.title).trim();
      if (args.location) updates.location = String(args.location).trim();

      if (Object.keys(updates).length === 0) {
        throw new ClarificationError(
          `What new date or time should meeting #${meeting.id} ("${meeting.title}") be moved to?`,
          { toolName: 'reschedule_meeting', missingFields: ['dateOrTime'], draftArgs: { meetingId: String(meeting.id) } }
        );
      }

      const nextDate = updates.date || meeting.date;
      const nextStart = updates.startTime || meeting.startTime;
      const nextEnd = updates.endTime || meeting.endTime;

      const warnings = meeting.googleEventId
        ? ['Connected Google Calendar invitees will receive updated time notifications.']
        : [];
      try {
        const availability = await meetingService.checkParticipantAvailability(
          {
            date: nextDate,
            startTime: nextStart,
            endTime: nextEnd,
            participantIds: meeting.participants || [],
            excludeMeetingId: meeting.id
          },
          data?.currentUser || { id: meeting.organizer, role: 'admin' }
        );
        if (availability && !availability.available && availability.conflicts.length > 0) {
          const first = availability.conflicts[0];
          const altMsg = availability.suggestedAlternatives?.[0]
            ? ` Alternative: ${availability.suggestedAlternatives[0].date} ${availability.suggestedAlternatives[0].startTime}-${availability.suggestedAlternatives[0].endTime}.`
            : '';
          warnings.push(`Overlap warning: "${first.title}" conflicts at the requested time.${altMsg}`);
        }
      } catch {
        // Non-blocking in prepare
      }

      return {
        actionLabel: 'Reschedule Meeting',
        summary: `Reschedule meeting #${meeting.id} ("${meeting.title}") to ${nextDate} (${nextStart}–${nextEnd}) and synchronize Google Calendar.`,
        reasoning: `Matched meeting #${meeting.id} in authorized scope.`,
        warnings,
        args: { meetingId: String(meeting.id), updates }
      };
    },
    async execute({ args, user }) {
      const { meeting, warnings } = await meetingService.updateMeeting(
        String(args.meetingId),
        { ...args.updates },
        user
      );
      return {
        recordType: 'meeting',
        recordId: meeting.id,
        route: '/meetings',
        message: `Meeting #${meeting.id} ("${meeting.title}") updated to ${meeting.date} ${meeting.startTime}–${meeting.endTime} (Sync: ${meeting.syncStatus}).`,
        warnings,
        record: meeting
      };
    }
  });

  registry.registerTool({
    name: 'cancel_meeting',
    module: 'meetings',
    label: 'Cancel Meeting',
    description: 'Cancel a scheduled meeting and remove its linked Google Calendar event.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'destructive',
    parameters: {
      type: 'object',
      properties: { meetingId: { type: 'string' } },
      required: ['meetingId']
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext);

      if (!meeting) {
        throw new ClarificationError(
          'Which meeting would you like to cancel? Specify the meeting number or title.',
          { toolName: 'cancel_meeting', missingFields: ['meetingId'] }
        );
      }

      return {
        actionLabel: 'Cancel Meeting',
        riskLevel: 'destructive',
        summary: `Cancel meeting #${meeting.id} ("${meeting.title}" on ${meeting.date} at ${meeting.startTime}).`,
        reasoning: `Matched meeting #${meeting.id}.`,
        warnings: ['Cancels the meeting and sends Google Calendar cancellation notices if synced.'],
        args: { meetingId: String(meeting.id), meetingTitle: meeting.title }
      };
    },
    async execute({ args, user }) {
      const { meeting, warnings } = await meetingService.updateMeeting(
        String(args.meetingId),
        { status: 'cancelled' },
        user
      );
      return {
        recordType: 'meeting',
        recordId: meeting.id,
        route: '/meetings',
        message: `Meeting #${meeting.id} ("${meeting.title}") has been cancelled.`,
        warnings,
        record: meeting
      };
    }
  });

  registry.registerTool({
    name: 'delete_meeting',
    module: 'meetings',
    label: 'Delete Meeting',
    description: 'Permanently delete a meeting record and remove any linked Google Calendar event.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'destructive',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'ID of the meeting to delete' },
        meetingTitle: { type: 'string', description: 'Title of the meeting to resolve if ID is omitted' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext);
      if (!meeting) {
        throw new ClarificationError('Which meeting should be deleted permanently? Specify the meeting ID or title.', {
          toolName: 'delete_meeting',
          missingFields: ['meetingId']
        });
      }
      return {
        actionLabel: 'Delete Meeting',
        riskLevel: 'destructive',
        summary: `Permanently delete meeting #${meeting.id} ("${meeting.title}").`,
        reasoning: `Matched meeting #${meeting.id}.`,
        warnings: ['Destructive action: permanently deletes the meeting and removes any synced Google Calendar event.'],
        args: { meetingId: String(meeting.id), meetingTitle: meeting.title }
      };
    },
    async execute({ args, user }) {
      const { warnings } = await meetingService.deleteMeeting(String(args.meetingId), user);
      return {
        recordType: 'meeting',
        recordId: String(args.meetingId),
        route: '/meetings',
        message: `Meeting #${args.meetingId}${args.meetingTitle ? ` ("${args.meetingTitle}")` : ''} deleted permanently.`,
        warnings,
        record: { id: String(args.meetingId), deleted: true }
      };
    }
  });

  registry.registerTool({
    name: 'bulk_delete_meetings',
    module: 'meetings',
    label: 'Bulk Delete Meetings',
    description: 'Permanently delete multiple meetings matching a temporal or status filter (e.g. all past/ended meetings or all cancelled meetings). Never deletes future scheduled meetings unless explicitly requested.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'destructive',
    parameters: {
      type: 'object',
      properties: {
        temporalFilter: { type: 'string', enum: ['past', 'cancelled', 'all_ended'] }
      }
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const lower = String(promptText || '').toLowerCase();
      const filterType =
        args.temporalFilter ||
        (/\bcancelled\b|\bcanceled\b/.test(lower) ? 'cancelled' : 'past');

      const nowMs = Date.now();
      const eligible = (data.meetings || []).filter((m) => {
        if (filterType === 'cancelled') return m.status === 'cancelled';
        if (!m.date) return false;
        const endStr = m.endTime || m.startTime || '23:59';
        const endMs = new Date(`${String(m.date).slice(0, 10)}T${endStr}:00`).getTime();
        return Number.isFinite(endMs) && endMs < nowMs;
      });

      if (eligible.length === 0) {
        throw new ClarificationError(
          `No ${filterType === 'cancelled' ? 'cancelled' : 'past'} meetings were found in your authorized scope to delete.`,
          { toolName: 'bulk_delete_meetings', missingFields: [] }
        );
      }

      const previewNames = eligible.slice(0, 5).map((m) => `"${m.title}" (${m.date})`).join(', ');
      return {
        actionLabel: 'Bulk Delete Meetings',
        riskLevel: 'destructive',
        isBulk: true,
        affectedCount: eligible.length,
        summary: `Permanently delete ${eligible.length} ${filterType === 'cancelled' ? 'cancelled' : 'past'} meeting(s): ${previewNames}${eligible.length > 5 ? `, and ${eligible.length - 5} more` : ''}. Future scheduled meetings will not be affected.`,
        reasoning: `Identified ${eligible.length} eligible ${filterType} meeting record(s) and excluded all upcoming meetings.`,
        warnings: [
          `Destructive bulk action: permanently deletes ${eligible.length} meeting(s) and any linked Google Calendar events.`
        ],
        args: {
          temporalFilter: filterType,
          meetingIds: eligible.map((m) => String(m.id)),
          meetingTitles: eligible.map((m) => m.title)
        }
      };
    },
    async execute({ args, user }) {
      const ids = Array.isArray(args.meetingIds) ? args.meetingIds.map(String) : [];
      const deletedIds = [];
      const failed = [];
      const warnings = [];

      for (const id of ids) {
        try {
          const res = await meetingService.deleteMeeting(id, user);
          deletedIds.push(id);
          if (Array.isArray(res?.warnings)) warnings.push(...res.warnings);
        } catch (err) {
          failed.push({ id, error: err.message });
        }
      }

      if (deletedIds.length === 0) {
        throw new Error(`Failed to delete meetings: ${failed[0]?.error || 'Unknown error'}`);
      }

      return {
        recordType: 'meeting',
        recordId: deletedIds[0],
        deletedIds,
        partialFailure: failed.length > 0,
        route: '/meetings',
        message: `Deleted ${deletedIds.length} of ${ids.length} ${args.temporalFilter || 'past'} meeting(s).${failed.length ? ` ${failed.length} failed.` : ''}`,
        warnings,
        record: { deleted: true, deletedCount: deletedIds.length }
      };
    }
  });

  registry.registerTool({
    name: 'retry_meeting_calendar_sync',
    module: 'meetings',
    label: 'Sync Meeting with Google Calendar & Meet',
    description: 'Synchronize or retry Google Calendar & Google Meet generation for an existing meeting.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'ID of the meeting to re-sync with Google Calendar' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext);
      if (!meeting) {
        throw new ClarificationError('Which meeting should be synchronized with Google Calendar? Specify its ID or title.', {
          toolName: 'retry_meeting_calendar_sync',
          missingFields: ['meetingId']
        });
      }
      return {
        actionLabel: 'Sync Meeting to Google Calendar',
        summary: `Synchronize meeting #${meeting.id} ("${meeting.title}") with Google Calendar and generate/verify its Google Meet link.`,
        reasoning: `Matched meeting #${meeting.id}.`,
        warnings: [],
        args: { meetingId: String(meeting.id) }
      };
    },
    async execute({ args, user }) {
      const { meeting, warnings } = await meetingService.retryCalendarSync(String(args.meetingId), user);
      return {
        recordType: 'meeting',
        recordId: meeting.id,
        route: '/meetings',
        message: `Meeting #${meeting.id} ("${meeting.title}") synchronized with Google Calendar.${meeting.meetingLink ? ` Meet URL: ${meeting.meetingLink}` : ''}`,
        warnings,
        record: meeting
      };
    }
  });

  registry.registerTool({
    name: 'check_google_calendar_status',
    module: 'meetings',
    label: 'Check Google Calendar Integration Status',
    description: 'Check whether Google Calendar OAuth and Google Meet generation are connected for your account.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        verify: { type: 'boolean', description: 'Whether to perform a live token verification check' }
      }
    },
    async execute({ user }) {
      const status = await googleCalendarService.getConnectionStatus(user.id, { verify: false });
      return {
        recordType: 'google_calendar_status',
        route: '/meetings',
        message:
          `### Google Calendar & Google Meet Integration\n` +
          `- **OAuth Configured**: ${status.configured ? 'Yes' : 'No'}\n` +
          `- **Your Account Connected**: ${status.connected ? 'Connected' : 'Disconnected'}\n` +
          `- **Target Calendar**: \`${status.calendarId}\` (${status.defaultTimeZone})\n` +
          `- **Auto Google Meet Conferencing**: ${status.connected ? 'Active for scheduled meetings' : 'Connect Google Calendar in Meetings -> Calendar Settings to enable'}`,
        record: status
      };
    }
  });

  registry.registerTool({
    name: 'get_meeting_prep',
    module: 'meetings',
    label: 'Generate Meeting Prep Brief',
    description: 'Generate preparation brief, attendee workload context, and talking points for a meeting.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'ID of the meeting to prepare for' }
      }
    },
    async prepare({ promptText, args, data, memoryContext, ClarificationError }) {
      const meeting =
        (args.meetingId && data.meetings.find((m) => String(m.id) === String(args.meetingId))) ||
        resolveMeeting(promptText, data.meetings, memoryContext) ||
        data.meetings.find((m) => m.status === 'scheduled');
      if (!meeting) {
        throw new ClarificationError('Which meeting would you like a preparation brief for?', {
          toolName: 'get_meeting_prep',
          missingFields: ['meetingId']
        });
      }
      return {
        actionLabel: 'Meeting Prep Brief',
        summary: `Prepare brief for meeting #${meeting.id}`,
        args: { meetingId: String(meeting.id) }
      };
    },
    async execute({ args, user }) {
      const prep = await meetingIntelligenceService.getMeetingPrep(String(args.meetingId), user);
      const mtg = prep.meeting || {};
      const talkingPoints = (prep.suggestedTalkingPoints || prep.talkingPoints || [])
        .map((pt) => `- ${pt}`)
        .join('\n');
      return {
        recordType: 'meeting_prep',
        recordId: String(args.meetingId),
        route: '/meetings',
        message:
          `### Meeting Prep: **${mtg.title || `Meeting #${args.meetingId}`}**\n` +
          `- **When**: ${mtg.date || '—'} · ${mtg.startTime || ''}–${mtg.endTime || ''}\n` +
          (mtg.meetingLink ? `- **Google Meet**: [${mtg.meetingLink}](${mtg.meetingLink})\n` : '') +
          (talkingPoints ? `\n**Suggested Talking Points:**\n${talkingPoints}` : ''),
        record: prep
      };
    }
  });

  registry.registerTool({
    name: 'suggest_meeting_slots',
    module: 'meetings',
    label: 'Suggest Available Meeting Slots',
    description: 'Find conflict-free time slots for a meeting with selected participants across CentralOps and Google Calendar FreeBusy.',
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
        durationMinutes: { type: 'number' },
        participantIds: { type: 'array', items: { type: 'string' } },
        timeZone: { type: 'string' }
      }
    },
    async prepare({ promptText, args, data, memoryContext }) {
      const matched = resolveMultipleEmployees(promptText, data.employees, memoryContext);
      const date = args.date || resolveDateISO(promptText, { defaultOffsetDays: 1 }).date;
      return {
        actionLabel: 'Suggest Meeting Slots',
        summary: `Find open slots on ${date}`,
        args: {
          query: promptText,
          date,
          ...(args.startTime ? { startTime: args.startTime } : {}),
          ...(args.endTime ? { endTime: args.endTime } : {}),
          ...(args.durationMinutes ? { durationMinutes: args.durationMinutes } : {}),
          ...(args.timeZone ? { timeZone: args.timeZone } : {}),
          participantIds: args.participantIds || matched.map((e) => String(e.userId))
        }
      };
    },
    async execute({ args, user }) {
      const res = await meetingIntelligenceService.suggestMeetingSlots(args, user);
      const slots = (res.suggestedSlots || (res.slots || []).filter((s) => s.status !== 'conflict'))
        .slice(0, 5)
        .map((s) => `- **${s.date || args.date} ${s.startTime}–${s.endTime}** (${s.statusLabel || (s.available === true ? 'Available (Verified)' : 'Unknown / Not Verified')})`)
        .join('\n');
      return {
        recordType: 'meeting_slots',
        route: '/meetings',
        message: `### Meeting Time Slots (${res.date || args.date} · Status: ${res.statusLabel || res.availabilityStatus})\n${slots || 'No open slots returned.'}\n\n_${res.note}_`,
        record: res
      };
    }
  });

  // ==================== INCIDENTS, ALERTS & ANNOUNCEMENTS ====================
  registry.registerTool({
    name: 'create_alert',
    module: 'alerts',
    label: 'Create Operational Alert',
    description: 'Publish an operational alert (OPS_ALERT) and notify active workspace users.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        message: { type: 'string' },
        severity: { type: 'string', enum: ['low', 'medium', 'high'] },
        department: { type: 'string' }
      },
      required: ['title', 'message']
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const lower = String(promptText || '').toLowerCase();
      const severity =
        args.severity && ['low', 'medium', 'high'].includes(args.severity)
          ? args.severity
          : /\b(critical|urgent|high|outage|severe)\b/.test(lower)
            ? 'high'
            : /\blow\b/.test(lower)
              ? 'low'
              : 'medium';

      const { title, message } = extractAlertTitleAndMessage(
        promptText,
        args,
        /^(please\s+)?(create|post|publish|send|raise|broadcast)\s+(an?\s+)?(high[- ]severity\s+|low[- ]severity\s+|medium[- ]severity\s+|critical\s+|urgent\s+)?(operational\s+)?(alert|warning)\s*(about|for|that|:)?\s*/i
      );

      if (!message) {
        throw new ClarificationError('Please specify the alert message or issue to publish.', {
          toolName: 'create_alert',
          missingFields: ['message']
        });
      }

      const department = args.department || resolveDepartment(promptText, data) || 'all';

      return {
        actionLabel: 'Create Operational Alert',
        summary: `Publish ${severity}-severity alert: "${title.slice(0, 100)}" (scope: ${department}).`,
        reasoning: 'Prepared operational alert for workspace notification.',
        warnings: ['Publishing an alert notifies active workspace users.'],
        args: {
          type: 'OPS_ALERT',
          title: title.slice(0, 80),
          message,
          severity,
          department
        }
      };
    },
    async execute({ args, user }) {
      const alert = await alertService.createAlert({
        type: args.type || 'OPS_ALERT',
        title: args.title,
        message: args.message,
        severity: args.severity || 'medium',
        priority: args.severity || 'medium',
        department: args.department || 'all',
        createdBy: user.id,
        createdByName: user.name,
        createdByRole: user.role,
        metadata: { source: 'ai-operator' }
      });
      if (!alert || !alert.id) {
        throw new Error('Alert service did not return a created alert record.');
      }
      return {
        recordType: 'alert',
        recordId: alert.id,
        route: '/alerts',
        message: `Operational alert #${alert.id} ("${alert.title}") published to workspace.`,
        record: alert
      };
    }
  });

  registry.registerTool({
    name: 'create_incident',
    module: 'alerts',
    label: 'Report Operational Incident',
    description: 'Create an Incident Report (INCIDENT_REPORT) with SLA deadlines, severity/priority, responsible manager, timeline, and notifications.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        message: { type: 'string' },
        severity: { type: 'string', enum: SEVERITY_LEVELS },
        priority: { type: 'string', enum: SEVERITY_LEVELS },
        category: { type: 'string' },
        department: { type: 'string' },
        assignedTo: { type: 'string' },
        responsibleManagerId: { type: 'string' }
      },
      required: ['title', 'message']
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const lower = String(promptText || '').toLowerCase();
      const severity =
        args.severity && SEVERITY_LEVELS.includes(String(args.severity).toLowerCase())
          ? String(args.severity).toLowerCase()
          : /\bcritical\b/.test(lower)
            ? 'critical'
            : /\blow\b/.test(lower)
              ? 'low'
              : /\bmedium\b/.test(lower)
                ? 'medium'
                : 'high';

      const { title, message } = extractAlertTitleAndMessage(
        promptText,
        args,
        /^(please\s+)?(create|report|log|open|raise|file)\s+(an?\s+)?(high[- ]severity\s+|medium[- ]severity\s+|low[- ]severity\s+|critical\s+|urgent\s+)?(operational\s+)?incident(\s+report)?\s*(about|for|on|that|:)?\s*/i
      );

      if (!message) {
        throw new ClarificationError(
          'What is the incident summary and impact? (e.g., `Report a high severity incident: Staging API gateway 502 spike in Engineering`)',
          { toolName: 'create_incident', missingFields: ['message'] }
        );
      }

      const department = args.department || resolveDepartment(promptText, data) || 'Operations';

      return {
        actionLabel: 'Report Operational Incident',
        summary: `Log ${severity}-severity incident **"${title.slice(0, 90)}"** (${department}) with SLA tracking and notify responsible owners.`,
        reasoning: 'Prepared INCIDENT_REPORT via incidentService with SLA deadlines and ownership.',
        warnings: ['Notifies responsible managers/assignees and initializes incident SLA tracking.'],
        args: {
          type: 'INCIDENT_REPORT',
          title: title.slice(0, 120),
          message,
          severity,
          priority: args.priority || severity,
          category: args.category || 'operations',
          department,
          ...(args.assignedTo ? { assignedTo: String(args.assignedTo) } : {}),
          ...(args.responsibleManagerId ? { responsibleManagerId: String(args.responsibleManagerId) } : {})
        }
      };
    },
    async execute({ args, user }) {
      const incident = await incidentService.createIncident(
        {
          title: args.title,
          message: args.message,
          severity: args.severity || 'high',
          priority: args.priority || args.severity || 'high',
          category: args.category || 'operations',
          department: args.department || 'Operations',
          assignedTo: args.assignedTo || null,
          responsibleManagerId: args.responsibleManagerId || null,
          metadata: { source: 'ai-operator' }
        },
        user
      );
      return {
        recordType: 'incident',
        recordId: incident.id,
        route: '/alerts',
        message: `Incident #${incident.id} ("${incident.title}") logged at **${incident.severity}** severity (Resolution SLA: ${incident.sla?.resolutionRemainingHuman || 'tracked'}).`,
        record: incident
      };
    }
  });

  registry.registerTool({
    name: 'create_announcement',
    module: 'alerts',
    label: 'Publish Internal Announcement',
    description: 'Broadcast a company or department announcement (INTERNAL_ANNOUNCEMENT).',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        message: { type: 'string' },
        department: { type: 'string' }
      },
      required: ['title', 'message']
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const { title, message } = extractAlertTitleAndMessage(
        promptText,
        args,
        /^(please\s+)?(create|post|publish|send|broadcast|make)\s+(an?\s+)?(internal\s+|company\s+|team\s+)?announcement\s*(about|for|that|:)?\s*/i
      );

      if (!message) {
        throw new ClarificationError(
          'What announcement message would you like to broadcast?',
          { toolName: 'create_announcement', missingFields: ['message'] }
        );
      }

      const contentGenerationService = require('../contentGenerationService');
      const genAnn = await contentGenerationService.generateAnnouncementContent({
        rawPrompt: promptText,
        topic: message
      });
      const finalTitle = args.title ? title : genAnn.title;
      const finalMessage = args.message ? message : genAnn.message;

      const department = args.department || resolveDepartment(promptText, data) || 'all';
      return {
        actionLabel: 'Publish Announcement',
        summary: `Broadcast announcement **"${finalTitle.slice(0, 90)}"** to **${department === 'all' ? 'All Departments' : department}**.`,
        reasoning: 'Prepared INTERNAL_ANNOUNCEMENT via alertService.',
        warnings: ['Sends an announcement notification to all active workspace users.'],
        args: {
          type: 'INTERNAL_ANNOUNCEMENT',
          title: finalTitle.slice(0, 100),
          message: finalMessage,
          severity: 'low',
          department
        }
      };
    },
    async execute({ args, user }) {
      const announcement = await alertService.createAlert({
        type: 'INTERNAL_ANNOUNCEMENT',
        title: args.title,
        message: args.message,
        severity: 'low',
        priority: 'low',
        department: args.department || 'all',
        createdBy: user.id,
        createdByName: user.name,
        createdByRole: user.role,
        metadata: { source: 'ai-operator' }
      });
      return {
        recordType: 'announcement',
        recordId: announcement.id,
        route: '/alerts',
        message: `Announcement #${announcement.id} ("${announcement.title}") published.`,
        record: announcement
      };
    }
  });

  registry.registerTool({
    name: 'acknowledge_alert',
    module: 'alerts',
    label: 'Acknowledge Alert / Incident',
    description: 'Acknowledge an active operational alert or incident.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        alertId: { type: 'string', description: 'ID of the alert or incident to acknowledge' }
      }
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const target =
        (args.alertId && data.alerts.find((a) => String(a.id) === String(args.alertId))) ||
        resolveAlert(promptText, data.alerts);
      if (!target) {
        throw new ClarificationError(
          'Which alert or incident should I acknowledge? Specify its ID or title (e.g., `Acknowledge alert #1`).',
          { toolName: 'acknowledge_alert', missingFields: ['alertId'] }
        );
      }
      return {
        actionLabel: 'Acknowledge Alert',
        summary: `Acknowledge ${target.type || 'alert'} #${target.id} ("${target.title}").`,
        reasoning: `Matched alert #${target.id}.`,
        warnings: [],
        args: { alertId: String(target.id), alertTitle: target.title }
      };
    },
    async execute({ args, user }) {
      const existing = await incidentService.getIncidentById(String(args.alertId), user);
      if (user?.role === 'employee') {
        const uid = String(user.id);
        const owner = existing.assignedTo || existing.userId || null;
        if (owner && String(owner) !== uid) {
          const err = new Error('You do not have authorization to acknowledge an incident assigned to another user.');
          err.statusCode = 403;
          err.isAuthorizationDenied = true;
          throw err;
        }
      }
      const updated = await alertService.acknowledgeAlert(String(args.alertId), user.id);
      return {
        recordType: 'alert',
        recordId: updated.id,
        route: '/alerts',
        message: `Alert #${updated.id} ("${updated.title}") acknowledged.`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'resolve_alert',
    module: 'alerts',
    label: 'Resolve Alert / Incident',
    description: 'Mark an active operational alert or incident as resolved.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        alertId: { type: 'string', description: 'ID of the alert or incident to resolve' }
      }
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const target =
        (args.alertId && data.alerts.find((a) => String(a.id) === String(args.alertId))) ||
        resolveAlert(promptText, data.alerts);
      if (!target) {
        throw new ClarificationError(
          'Which alert or incident should be marked as resolved? Specify its ID or title.',
          { toolName: 'resolve_alert', missingFields: ['alertId'] }
        );
      }
      return {
        actionLabel: 'Resolve Alert / Incident',
        summary: `Mark ${target.type || 'alert'} #${target.id} ("${target.title}") as **resolved**.`,
        reasoning: `Matched active alert #${target.id}.`,
        warnings: [],
        args: { alertId: String(target.id), alertTitle: target.title }
      };
    },
    async execute({ args, user }) {
      await incidentService.getIncidentById(String(args.alertId), user);
      const updated = await alertService.resolveAlert(String(args.alertId));
      return {
        recordType: 'alert',
        recordId: updated.id,
        route: '/alerts',
        message: `Alert #${updated.id} ("${updated.title}") marked as resolved.`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'delete_alert',
    module: 'alerts',
    label: 'Delete Alert Record',
    description: 'Permanently delete an alert, incident, or announcement record.',
    allowedRoles: ['admin'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'destructive',
    parameters: {
      type: 'object',
      properties: {
        alertId: { type: 'string', description: 'ID of the alert record to delete' }
      }
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const target =
        (args.alertId && data.alerts.find((a) => String(a.id) === String(args.alertId))) ||
        resolveAlert(promptText, data.alerts);
      if (!target) {
        throw new ClarificationError('Which alert ID should be deleted permanently?', {
          toolName: 'delete_alert',
          missingFields: ['alertId']
        });
      }
      return {
        actionLabel: 'Delete Alert',
        riskLevel: 'destructive',
        summary: `Permanently delete alert #${target.id} ("${target.title}").`,
        reasoning: 'Admin-only alert deletion.',
        warnings: ['Destructive action: permanently removes this alert from history.'],
        args: { alertId: String(target.id), alertTitle: target.title }
      };
    },
    async execute({ args }) {
      await alertService.deleteAlert(String(args.alertId));
      return {
        recordType: 'alert',
        recordId: String(args.alertId),
        route: '/alerts',
        message: `Alert #${args.alertId} deleted permanently.`,
        record: { id: String(args.alertId), deleted: true }
      };
    }
  });

  registry.registerTool({
    name: 'scan_predictive_alerts',
    module: 'alerts',
    label: 'Sync Predictive Risk Alerts',
    description: 'Scan workspace anomalies and synchronize predictive alerts into the live alert feed.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Optional department scope for predictive alert scanning' }
      }
    },
    async prepare() {
      return {
        actionLabel: 'Sync Predictive Alerts',
        summary: 'Run predictive risk radar scan and publish any newly detected anomaly alerts.',
        reasoning: 'Executes predictiveAlertService.syncPredictiveAlerts.',
        warnings: [],
        args: {}
      };
    },
    async execute({ user }) {
      const res = await predictiveAlertService.syncPredictiveAlerts(user);
      return {
        recordType: 'predictive_alerts',
        route: '/alerts',
        message: `Predictive risk scan completed (${res.createdCount ?? res.syncedCount ?? 0} new alert(s) synchronized).`,
        record: res
      };
    }
  });
}

module.exports = { registerMeetingAndAlertTools };
