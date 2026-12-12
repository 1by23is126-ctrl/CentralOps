const { v4: uuidv4 } = require('uuid');
const dbService = require('../../utils/dbService');
const meetingService = require('../meetingService');
const googleCalendarService = require('../googleCalendarService');
const scopedContextService = require('./scopedContextService');
const { aiProvider, sanitizeForPrompt } = require('./aiProvider');

class MeetingIntelligenceService {
  async assertCanAccessMeeting(meetingId, user) {
    const meeting = await meetingService.getMeetingByIdForUser(meetingId, user);
    return meeting;
  }

  async getMeetingPrep(meetingId, user) {
    const meeting = await this.assertCanAccessMeeting(meetingId, user);
    const data = await scopedContextService.loadScopedWorkspaceData(user);
    const participantIds = new Set((meeting.participants || []).map(String));
    participantIds.add(String(meeting.organizer));

    // Relevant active & overdue tasks for participants or matching project keywords
    const relevantTasks = data.tasks.filter(
      (t) =>
        t.status !== 'completed' &&
        t.status !== 'cancelled' &&
        (participantIds.has(String(t.assignedTo)) ||
          (t.projectName && meeting.title.toLowerCase().includes(String(t.projectName).toLowerCase())))
    );

    const now = Date.now();
    const overdueTasks = relevantTasks.filter((t) => t.deadline && new Date(t.deadline).getTime() < now);

    // Previous meetings involving overlapping participants or organizer
    const previousMeetings = data.meetings
      .filter((m) => String(m.id) !== String(meeting.id))
      .filter((m) => String(m.organizer) === String(meeting.organizer) || (m.participants || []).some((p) => participantIds.has(String(p))))
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .slice(0, 3);

    const openFollowUps = [];
    for (const prev of previousMeetings) {
      for (const item of prev.actionItems || []) {
        if (item.status !== 'completed') {
          openFollowUps.push({
            fromMeetingId: prev.id,
            fromMeetingTitle: prev.title,
            date: prev.date,
            ...item
          });
        }
      }
    }

    // Group project summary from relevant tasks
    const projectCounts = {};
    for (const t of relevantTasks) {
      const pName = t.projectName || 'General Operations';
      if (!projectCounts[pName]) projectCounts[pName] = { projectName: pName, active: 0, overdue: 0 };
      projectCounts[pName].active += 1;
      if (t.deadline && new Date(t.deadline).getTime() < now) projectCounts[pName].overdue += 1;
    }

    const defaultAgenda = [
      `1. Welcome & Context: ${meeting.title} (${meeting.date} ${meeting.startTime}–${meeting.endTime})`,
      openFollowUps.length > 0
        ? `2. Follow-ups from Previous Meetings (${openFollowUps.length} open item(s))`
        : '2. Progress Check on Current Deliverables',
      overdueTasks.length > 0
        ? `3. Overdue & Blocker Resolution (${overdueTasks.length} overdue task(s) across attendees)`
        : `3. Active Task Alignment (${relevantTasks.length} active task(s) in participant scope)`,
      '4. Decisions, Action Items, Owners & Deadlines Confirmation'
    ];

    let agenda = defaultAgenda;
    const cfg = aiProvider.getConfig();
    if (cfg.externalLLMConfigured) {
      try {
        const res = await aiProvider.generate({
          systemPrompt: [
            'Generate a concise 4-5 item meeting agenda grounded strictly in <workspace_data>. Return JSON {"agenda": ["item1", ...]}.',
            sanitizeForPrompt({
              meeting: { title: meeting.title, description: meeting.description, date: meeting.date },
              relevantTasks: relevantTasks.slice(0, 10).map((t) => ({ title: t.title, status: t.status, priority: t.priority, deadline: t.deadline })),
              openFollowUps: openFollowUps.slice(0, 8)
            })
          ].join('\n'),
          messages: [{ role: 'user', content: 'Prepare meeting agenda' }]
        });
        const match = res?.text?.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (Array.isArray(parsed.agenda) && parsed.agenda.length > 0) {
            agenda = parsed.agenda.map(String);
          }
        }
      } catch {
        // Keep deterministic grounded agenda
      }
    }

    return {
      meetingId: meeting.id,
      title: meeting.title,
      date: meeting.date,
      startTime: meeting.startTime,
      endTime: meeting.endTime,
      agenda,
      projectSummaries: Object.values(projectCounts),
      outstandingTasks: relevantTasks.slice(0, 8).map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        priority: t.priority,
        deadline: t.deadline,
        assigneeName: data.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned'
      })),
      previousFollowUps: openFollowUps,
      previousMeetingsCount: previousMeetings.length
    };
  }

  async analyzeMeetingTranscript(meetingId, { transcriptText = '', saveToMeeting = true }, user) {
    const meeting = await this.assertCanAccessMeeting(meetingId, user);
    const text = String(transcriptText || meeting.notes || '').trim();
    if (!text) {
      const error = new Error('Please provide meeting notes or transcript text to analyze.');
      error.statusCode = 400;
      throw error;
    }

    const data = await scopedContextService.loadScopedWorkspaceData(user);
    const participantPool = (meeting.participantDetails || []).map((p) => ({
      userId: p.userId,
      name: p.name
    }));

    let summary = '';
    let extractedItems = [];
    const cfg = aiProvider.getConfig();

    if (cfg.externalLLMConfigured) {
      try {
        const res = await aiProvider.generate({
          systemPrompt: [
            'Analyze the provided meeting transcript/notes strictly without inventing facts outside the text.',
            'Return JSON: { "summary": string, "actionItems": [{ "title": string, "ownerName": string|null, "suggestedDeadlineDays": number, "priority": "high"|"medium"|"low" }] }',
            sanitizeForPrompt({ meetingTitle: meeting.title, participants: participantPool, transcriptText: text })
          ].join('\n'),
          messages: [{ role: 'user', content: 'Summarize and extract action items.' }]
        });
        const match = res?.text?.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (parsed.summary) summary = String(parsed.summary);
          if (Array.isArray(parsed.actionItems)) {
            extractedItems = parsed.actionItems.map((item) => {
              const matchedEmp =
                participantPool.find((p) => item.ownerName && p.name.toLowerCase().includes(String(item.ownerName).toLowerCase())) ||
                data.employees.find((e) => item.ownerName && e.name.toLowerCase().includes(String(item.ownerName).toLowerCase()));
              const days = Math.max(1, Math.min(30, Number(item.suggestedDeadlineDays) || 3));
              return {
                id: uuidv4(),
                title: String(item.title || '').slice(0, 140),
                ownerUserId: matchedEmp?.userId || null,
                ownerName: matchedEmp?.name || item.ownerName || 'Unassigned',
                dueDate: new Date(Date.now() + days * 86400000).toISOString().split('T')[0],
                priority: ['high', 'medium', 'low'].includes(item.priority) ? item.priority : 'medium',
                status: 'pending'
              };
            });
          }
        }
      } catch {
        // Fall through to deterministic transcript parser
      }
    }

    if (!summary) {
      const lines = text
        .split(/\r?\n|(?<=[.!?])\s+/)
        .map((l) => l.trim())
        .filter(Boolean);

      summary = lines.slice(0, 3).join(' ');

      const actionCandidates = lines.filter((l) =>
        /\b(action|todo|will|need to|follow up|assign|prepare|review|fix|send|update|by\s+\w+)\b/i.test(l)
      );

      const sourceLines = actionCandidates.length > 0 ? actionCandidates.slice(0, 6) : lines.slice(0, 3);
      extractedItems = sourceLines.map((line, idx) => {
        const matchedParticipant =
          participantPool.find((p) => line.toLowerCase().includes(p.name.toLowerCase())) ||
          data.employees.find((e) => line.toLowerCase().includes(e.name.toLowerCase())) ||
          participantPool[idx % Math.max(1, participantPool.length)] ||
          null;

        const priority = /\b(urgent|asap|critical|immediately|blocker)\b/i.test(line) ? 'high' : 'medium';
        const days = priority === 'high' ? 2 : 5;
        return {
          id: uuidv4(),
          title: line.replace(/^[-*•\d.)\s]+/, '').slice(0, 140),
          ownerUserId: matchedParticipant?.userId || null,
          ownerName: matchedParticipant?.name || 'Needs Owner Confirmation',
          dueDate: new Date(Date.now() + days * 86400000).toISOString().split('T')[0],
          priority,
          status: 'pending'
        };
      });
    }

    const intelligencePayload = {
      summary,
      actionItems: extractedItems,
      analyzedAt: new Date().toISOString(),
      sourceNote: 'Generated from user-provided meeting notes/transcript text (live audio recording/transcription is not active).'
    };

    if (saveToMeeting && (user.role === 'admin' || String(meeting.organizer) === String(user.id))) {
      await dbService.update('meetings', meeting.id, {
        notes: text,
        aiSummary: summary,
        actionItems: extractedItems,
        aiAnalyzedAt: intelligencePayload.analyzedAt
      });
    }

    return intelligencePayload;
  }

  async updateActionItemStatus(meetingId, actionItemId, status, user) {
    const meeting = await this.assertCanAccessMeeting(meetingId, user);
    const items = Array.isArray(meeting.actionItems) ? [...meeting.actionItems] : [];
    const idx = items.findIndex((i) => String(i.id) === String(actionItemId));
    if (idx === -1) {
      const error = new Error('Action item not found on this meeting');
      error.statusCode = 404;
      throw error;
    }
    items[idx] = { ...items[idx], status: status === 'completed' ? 'completed' : 'pending' };
    await dbService.update('meetings', meeting.id, { actionItems: items });
    return items[idx];
  }

  async suggestMeetingSlots({ query = '', date = '', startTime = '10:00', endTime = '11:00', durationMinutes = null, participantIds = [], timeZone = null }, user) {
    if (user.role === 'employee') {
      const error = new Error('Only managers and administrators can run team scheduling assistance');
      error.statusCode = 403;
      throw error;
    }

    const invitees = await meetingService.getEligibleInvitees(user);
    const lower = String(query || '').toLowerCase();

    let targetParticipants = [];
    if (Array.isArray(participantIds) && participantIds.length > 0) {
      const set = new Set(participantIds.map(String));
      targetParticipants = invitees.filter((e) => set.has(String(e.userId)));
    } else {
      const named = invitees.filter((e) => lower.includes(String(e.name).toLowerCase()));
      targetParticipants = named.length > 0 ? named : invitees.slice(0, Math.min(4, invitees.length));
    }

    const targetDate =
      date ||
      (() => {
        const d = new Date();
        d.setDate(d.getDate() + (/tomorrow/i.test(lower) ? 1 : /next week/i.test(lower) ? 7 : 2));
        return d.toISOString().split('T')[0];
      })();

    const availability = await meetingService.checkParticipantAvailability(
      {
        date: targetDate,
        startTime,
        endTime,
        durationMinutes,
        timeZone,
        participantIds: targetParticipants.map((p) => String(p.userId))
      },
      user
    );

    const openSlots = (availability.slots || []).filter((s) => s.status !== 'conflict');
    const suggestedSlots =
      openSlots.length > 0 ? openSlots : (availability.suggestedAlternatives || []);

    let note = 'Slots checked against CentralOps scheduled meetings and verified via live Google Calendar FreeBusy.';
    if (availability.googleFreeBusy.needsReauthorization) {
      note = 'Google Calendar requires re-authorization for calendar.events.freebusy; candidate slots with no CentralOps conflicts are marked Unknown / Not Verified externally.';
    } else if (!availability.googleFreeBusy.queried || availability.availabilityStatus === 'unknown_not_verified') {
      note = 'Google Calendar FreeBusy could not verify all participants; slots with no CentralOps conflicts are marked Unknown / Not Verified.';
    }

    return {
      suggestedTitle: query ? query.slice(0, 90) : 'Team Project Review',
      date: availability.date,
      timeZone: availability.timeZone,
      availabilityStatus: availability.availabilityStatus,
      statusLabel: availability.statusLabel,
      participants: targetParticipants.map((p) => ({
        userId: p.userId,
        name: p.name,
        email: p.email,
        department: p.department
      })),
      participantStatuses: availability.participantStatuses,
      slots: availability.slots,
      suggestedSlots,
      suggestedAlternatives: availability.suggestedAlternatives,
      googleCalendarConnected: availability.googleFreeBusy.connected,
      googleFreeBusyQueried: availability.googleFreeBusy.queried,
      needsReauthorization: availability.googleFreeBusy.needsReauthorization,
      warnings: availability.warnings,
      note
    };
  }
}

module.exports = new MeetingIntelligenceService();
