const { v4: uuidv4 } = require('uuid');
const dbService = require('../utils/dbService');
const auditService = require('./auditService');
const notificationService = require('./notificationService');
const googleCalendarService = require('./googleCalendarService');

const COLLECTION = 'meetings';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class MeetingService {
  normalizeDate(dateValue) {
    return googleCalendarService.normalizeDateString(dateValue);
  }

  validateTimeRange(startTime, endTime) {
    if (!startTime || !endTime) return;
    const [sh, sm] = String(startTime).split(':').map(Number);
    const [eh, em] = String(endTime).split(':').map(Number);
    if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) {
      const error = new Error('Invalid start or end time format');
      error.statusCode = 400;
      throw error;
    }
    if (eh * 60 + em <= sh * 60 + sm) {
      const error = new Error('End time must be later than start time');
      error.statusCode = 400;
      throw error;
    }
  }

  assertCanModifyMeeting(meeting, actingUser) {
    if (!actingUser || typeof actingUser === 'string') return;
    if (actingUser.role === 'admin') return;
    if (actingUser.role === 'manager' && String(meeting.organizer) === String(actingUser.id)) return;

    const error = new Error('You are not authorized to modify or delete meetings you did not create');
    error.statusCode = 403;
    throw error;
  }

  async getEligibleInvitees(user) {
    const [employees, teams] = await Promise.all([
      dbService.findAll('employees'),
      dbService.findAll('teams')
    ]);

    const activeEmployees = employees.filter((e) => e.status !== 'inactive');

    if (!user || user.role === 'admin') {
      return activeEmployees;
    }

    if (user.role === 'manager') {
      const managerTeams = teams.filter(
        (t) =>
          String(t.managerId) === String(user.id) ||
          (t.members || []).some((m) => String(m.userId) === String(user.id))
      );
      const teamUserIds = new Set(
        managerTeams.flatMap((t) => [
          String(t.managerId),
          ...(t.members || []).map((m) => String(m.userId))
        ])
      );

      return activeEmployees.filter(
        (emp) =>
          String(emp.managerId) === String(user.id) ||
          teamUserIds.has(String(emp.userId)) ||
          String(emp.userId) === String(user.id)
      );
    }

    return [];
  }

  async enforceManagerParticipantScope(participantIds = [], actingUser) {
    if (!actingUser || typeof actingUser !== 'object' || actingUser.role !== 'manager') {
      return;
    }
    const eligible = await this.getEligibleInvitees(actingUser);
    const eligibleUserIds = new Set(eligible.map((e) => String(e.userId)));
    const allEmployees = await dbService.findAll('employees');
    const knownActiveIds = new Set(allEmployees.filter((e) => e.status !== 'inactive').map((e) => String(e.userId)));

    for (const rawId of participantIds || []) {
      const uid = String(rawId);
      if (knownActiveIds.has(uid) && !eligibleUserIds.has(uid)) {
        const error = new Error('Managers can only invite employees who report to them or belong to their assigned team');
        error.statusCode = 403;
        throw error;
      }
    }
  }

  normalizeMeetingRecord(meeting) {
    if (!meeting) return meeting;
    const isMeet = googleCalendarService.isGoogleMeetUrl(meeting.meetingLink);
    return {
      ...meeting,
      date: this.normalizeDate(meeting.date),
      timeZone: meeting.timeZone || googleCalendarService.getOAuthConfig().defaultTimeZone || 'UTC',
      googleEventId: meeting.googleEventId || null,
      googleCalendarId: meeting.googleCalendarId || null,
      googleCalendarHtmlLink: meeting.googleCalendarHtmlLink || null,
      googleOwnerUserId: meeting.googleOwnerUserId || null,
      googleConferenceId: meeting.googleConferenceId || null,
      conferenceRequestId: meeting.conferenceRequestId || null,
      generateMeet: meeting.generateMeet !== false,
      meetStatus: meeting.meetStatus || (isMeet ? 'ready' : meeting.meetingLink ? 'custom' : 'none'),
      syncRequestId: meeting.syncRequestId || null,
      syncStatus: meeting.syncStatus || (meeting.googleEventId ? 'SYNCED' : 'FAILED'),
      syncError: meeting.syncError || null,
      lastSyncedAt: meeting.lastSyncedAt || null
    };
  }

  async resolveParticipantAttendees(participantIds = []) {
    const [employees, users] = await Promise.all([
      dbService.findAll('employees'),
      dbService.findAll('users')
    ]);

    const employeeByUserId = new Map(employees.map((e) => [String(e.userId), e]));
    const userById = new Map(users.map((u) => [String(u.id), u]));
    const uniqueIds = Array.from(new Set((participantIds || []).map((id) => String(id)).filter(Boolean)));

    const activeParticipantIds = [];
    const attendees = [];
    const participantDetails = [];
    const warnings = [];
    const seenEmails = new Set();

    for (const userId of uniqueIds) {
      const user = userById.get(userId);
      const emp = employeeByUserId.get(userId);

      if (!user && !emp) {
        warnings.push(`Skipped unknown employee ID ${userId}.`);
        continue;
      }

      const isActiveUser = user ? user.isActive !== false : true;
      const isActiveEmployee = emp ? emp.status !== 'inactive' : true;
      const displayName = emp?.name || user?.name || `User ${userId}`;

      if (!isActiveUser || !isActiveEmployee) {
        warnings.push(`Skipped inactive/deleted employee "${displayName}" from meeting invite.`);
        continue;
      }

      activeParticipantIds.push(userId);
      const email = (emp?.email || user?.email || '').trim();
      const hasValidEmail = EMAIL_REGEX.test(email);

      participantDetails.push({
        userId,
        name: displayName,
        email: hasValidEmail ? email : null,
        department: emp?.department || null,
        position: emp?.position || null
      });

      if (!hasValidEmail) {
        warnings.push(`Assigned employee "${displayName}" has no valid email address; omitted from Google Calendar invite.`);
        continue;
      }

      const emailKey = email.toLowerCase();
      if (!seenEmails.has(emailKey)) {
        seenEmails.add(emailKey);
        attendees.push({ email, name: displayName });
      }
    }

    return { activeParticipantIds, attendees, participantDetails, warnings };
  }

  formatAvailabilityConflictMessage(availability) {
    if (!availability || !availability.conflicts?.length) return '';
    const conflictSummary = availability.conflicts
      .slice(0, 2)
      .map((c) => {
        const range = c.startTime
          ? `${c.startTime}–${c.endTime}`
          : `${c.localStart || googleCalendarService.formatIsoToHHMM(c.start, availability.timeZone)}–${c.localEnd || googleCalendarService.formatIsoToHHMM(c.end, availability.timeZone)}`;
        return `${c.title} (${range} ${availability.timeZone || ''})`.trim();
      })
      .join('; ');
    const altSummary = availability.suggestedAlternatives?.[0]
      ? ` Suggested alternative: ${availability.suggestedAlternatives[0].date} ${availability.suggestedAlternatives[0].startTime}–${availability.suggestedAlternatives[0].endTime}.`
      : '';
    return `Scheduling conflict detected: ${conflictSummary}.${altSummary}`;
  }

  /**
   * Checks both CentralOps scheduled meetings AND live Google Calendar FreeBusy API
   * (when connected) for the acting user and all requested participants, returning
   * conflict details plus alternative conflict-free candidate windows.
   */
  async checkParticipantAvailability(
    { date, startTime = '10:00', endTime = '11:00', participantIds = [], timeZone = null, excludeMeetingId = null, durationMinutes = null },
    actingUser
  ) {
    const normalizedDate = this.normalizeDate(date);
    if (!normalizedDate || !/^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)) {
      const error = new Error('A valid target date (YYYY-MM-DD) is required to check availability');
      error.statusCode = 400;
      throw error;
    }

    this.validateTimeRange(startTime, endTime);
    const tz = googleCalendarService.validateTimeZone(timeZone);

    if (actingUser && typeof actingUser === 'object') {
      await this.enforceManagerParticipantScope(participantIds || [], actingUser);
    }

    const { activeParticipantIds, attendees, participantDetails, warnings } = await this.resolveParticipantAttendees(
      participantIds || []
    );

    const [employees, users, allMeetings] = await Promise.all([
      dbService.findAll('employees'),
      dbService.findAll('users'),
      dbService.findAll(COLLECTION)
    ]);

    const employeeByUserId = new Map(employees.map((e) => [String(e.userId), e]));
    const userById = new Map(users.map((u) => [String(u.id), u]));

    const actorId = actingUser && typeof actingUser === 'object' ? String(actingUser.id) : actingUser ? String(actingUser) : null;
    const actorEmp = actorId ? employeeByUserId.get(actorId) : null;
    const actorUser = actorId ? userById.get(actorId) : null;
    const actorEmail = (actorEmp?.email || actorUser?.email || '').trim().toLowerCase();

    const emailToParticipant = new Map();
    for (const p of participantDetails) {
      if (p.email) emailToParticipant.set(p.email.toLowerCase(), p);
    }
    if (EMAIL_REGEX.test(actorEmail) && !emailToParticipant.has(actorEmail)) {
      emailToParticipant.set(actorEmail, {
        userId: actorId,
        name: actorEmp?.name || actorUser?.name || actingUser?.name || `User ${actorId}`,
        email: actorEmail
      });
    }

    const participantIdSet = new Set([actorId, ...activeParticipantIds].filter(Boolean));
    const allQueryEmails = Array.from(emailToParticipant.keys());

    // 1. CentralOps internal meeting conflicts for `normalizedDate`
    const internalDayMeetings = allMeetings.filter(
      (m) =>
        m.status !== 'cancelled' &&
        String(m.id) !== String(excludeMeetingId || '') &&
        this.normalizeDate(m.date) === normalizedDate &&
        (participantIdSet.has(String(m.organizer)) ||
          (m.participants || []).some((pid) => participantIdSet.has(String(pid))))
    );

    const conflicts = [];
    for (const m of internalDayMeetings) {
      if (m.startTime < endTime && m.endTime > startTime) {
        const overlappingIds = [
          String(m.organizer),
          ...(m.participants || []).map(String)
        ].filter((id) => participantIdSet.has(id));
        const overlappingNames = Array.from(new Set(overlappingIds)).map(
          (id) => employeeByUserId.get(id)?.name || userById.get(id)?.name || `User ${id}`
        );
        conflicts.push({
          source: 'centralops',
          meetingId: m.id,
          title: m.title,
          date: normalizedDate,
          startTime: m.startTime,
          endTime: m.endTime,
          participants: overlappingNames
        });
      }
    }

    // 2. Live Google Calendar FreeBusy check for organizer + participant emails
    const dayStartIso = googleCalendarService.localDateTimeToIso(normalizedDate, '00:00', tz);
    const dayEndIso = googleCalendarService.localDateTimeToIso(normalizedDate, '23:59', tz);
    const reqStartMs = Date.parse(googleCalendarService.localDateTimeToIso(normalizedDate, startTime, tz));
    const reqEndMs = Date.parse(googleCalendarService.localDateTimeToIso(normalizedDate, endTime, tz));

    let googleFreeBusy = {
      queried: false,
      connected: false,
      timeZone: tz,
      calendars: {},
      calendarErrors: {},
      reason: null
    };

    if (actorId && typeof googleCalendarService.queryFreeBusy === 'function') {
      try {
        const fbRes = await googleCalendarService.queryFreeBusy(actorId, {
          timeMin: dayStartIso,
          timeMax: dayEndIso,
          emails: allQueryEmails,
          timeZone: tz
        });
        googleFreeBusy = fbRes;
        if (fbRes.needsReauthorization || fbRes.status === 'insufficient_permissions') {
          warnings.push(
            fbRes.reason ||
              'Google Calendar FreeBusy permission (calendar.events.freebusy) is missing. Re-authorize Google Calendar to verify participant availability.'
          );
        } else if (!fbRes.queried && fbRes.reason) {
          warnings.push(`Google Calendar FreeBusy unavailable (${fbRes.reason}); participant availability is Unknown / Not Verified.`);
        }
        if (fbRes.queried && fbRes.calendarErrors && Object.keys(fbRes.calendarErrors).length > 0) {
          for (const [calKey, errs] of Object.entries(fbRes.calendarErrors)) {
            const owner = emailToParticipant.get(calKey.toLowerCase());
            warnings.push(
              `Google Calendar FreeBusy could not verify ${owner?.name || calKey} (${errs.join(', ')}) — status set to Unknown / Not Verified.`
            );
          }
        }
      } catch (err) {
        googleFreeBusy = {
          queried: false,
          connected: true,
          freeBusyAuthorized: false,
          needsReauthorization: false,
          status: 'failed',
          timeZone: tz,
          calendars: {},
          calendarErrors: {},
          reason: err.message || 'Google Calendar FreeBusy lookup failed'
        };
        warnings.push(`Google Calendar FreeBusy unavailable (${googleFreeBusy.reason}); participant availability is Unknown / Not Verified.`);
      }
    } else if (actorId) {
      warnings.push('Google Calendar FreeBusy check unavailable; participant availability is Unknown / Not Verified.');
    }

    const busyRanges = [];
    if (googleFreeBusy.queried && googleFreeBusy.calendars) {
      for (const [calKey, intervals] of Object.entries(googleFreeBusy.calendars)) {
        const owner =
          emailToParticipant.get(calKey.toLowerCase()) ||
          (calKey === (googleFreeBusy.calendarId || 'primary')
            ? {
                userId: actorId,
                name: actorEmp?.name || actorUser?.name || actingUser?.name || 'Organizer',
                email: actorEmail || calKey
              }
            : { name: calKey, email: calKey });

        for (const interval of intervals || []) {
          const bStartMs = Date.parse(interval.start);
          const bEndMs = Date.parse(interval.end);
          if (Number.isNaN(bStartMs) || Number.isNaN(bEndMs)) continue;
          busyRanges.push({ ...interval, startMs: bStartMs, endMs: bEndMs, owner, calKey });

          if (bStartMs < reqEndMs && bEndMs > reqStartMs) {
            conflicts.push({
              source: 'google_calendar',
              calendarId: calKey,
              participantName: owner.name,
              participantEmail: owner.email || null,
              date: normalizedDate,
              start: interval.start,
              end: interval.end,
              localStart: googleCalendarService.formatIsoToHHMM(interval.start, tz),
              localEnd: googleCalendarService.formatIsoToHHMM(interval.end, tz),
              title: `Google Calendar busy (${owner.name})`
            });
          }
        }
      }
    }

    const calErrors = googleFreeBusy.calendarErrors || {};
    const calErrorsLower = new Map(Object.entries(calErrors).map(([k, v]) => [k.toLowerCase(), v]));
    const participantListForStatus = [
      ...(actorId && !participantDetails.some((p) => String(p.userId) === String(actorId))
        ? [{
            userId: actorId,
            name: actorEmp?.name || actorUser?.name || actingUser?.name || `User ${actorId}`,
            email: EMAIL_REGEX.test(actorEmail) ? actorEmail : null,
            role: 'organizer'
          }]
        : []),
      ...participantDetails.map((p) => ({
        ...p,
        role: String(p.userId) === String(actorId) ? 'organizer' : 'participant'
      }))
    ];

    const participantStatuses = participantListForStatus.map((person) => {
      const pid = String(person.userId);
      const emailLower = person.email ? person.email.toLowerCase() : null;
      const internalOverlap = internalDayMeetings.some(
        (m) =>
          m.startTime < endTime &&
          m.endTime > startTime &&
          (String(m.organizer) === pid || (m.participants || []).map(String).includes(pid))
      );
      const googleOverlap = busyRanges.some(
        (b) =>
          b.startMs < reqEndMs &&
          b.endMs > reqStartMs &&
          ((emailLower && b.calKey.toLowerCase() === emailLower) ||
            (person.role === 'organizer' && b.calKey === (googleFreeBusy.calendarId || 'primary')))
      );

      if (internalOverlap || googleOverlap) {
        return {
          userId: pid,
          name: person.name,
          email: person.email,
          role: person.role,
          available: false,
          status: 'conflict',
          statusLabel: 'Conflict Detected',
          verificationReason: googleOverlap
            ? 'Google Calendar FreeBusy reported a busy interval.'
            : 'CentralOps scheduled meeting overlap.'
        };
      }

      if (!emailLower) {
        return {
          userId: pid,
          name: person.name,
          email: null,
          role: person.role,
          available: null,
          status: 'unknown_not_verified',
          statusLabel: 'Unknown / Not Verified',
          verificationReason: 'No valid email address on profile for FreeBusy lookup.'
        };
      }

      if (!googleFreeBusy.connected) {
        return {
          userId: pid,
          name: person.name,
          email: person.email,
          role: person.role,
          available: null,
          status: 'unknown_not_verified',
          statusLabel: 'Unknown / Not Verified',
          verificationReason: googleFreeBusy.reason || 'Organizer Google Calendar account is not connected.'
        };
      }

      if (googleFreeBusy.needsReauthorization) {
        return {
          userId: pid,
          name: person.name,
          email: person.email,
          role: person.role,
          available: null,
          status: 'unknown_not_verified',
          statusLabel: 'Unknown / Not Verified',
          verificationReason: 'Google Calendar requires re-authorization for FreeBusy permission (calendar.events.freebusy).'
        };
      }

      if (!googleFreeBusy.queried) {
        return {
          userId: pid,
          name: person.name,
          email: person.email,
          role: person.role,
          available: null,
          status: 'unknown_not_verified',
          statusLabel: 'Unknown / Not Verified',
          verificationReason: googleFreeBusy.reason || 'Google Calendar FreeBusy could not be queried.'
        };
      }

      const emailErr = calErrorsLower.get(emailLower) || (person.role === 'organizer' ? calErrorsLower.get(String(googleFreeBusy.calendarId || 'primary').toLowerCase()) : null);
      if (emailErr) {
        return {
          userId: pid,
          name: person.name,
          email: person.email,
          role: person.role,
          available: null,
          status: 'unknown_not_verified',
          statusLabel: 'Unknown / Not Verified',
          verificationReason: `Google Calendar error: ${emailErr.join(', ')}`
        };
      }

      return {
        userId: pid,
        name: person.name,
        email: person.email,
        role: person.role,
        available: true,
        status: 'verified_available',
        statusLabel: 'Available (Verified)',
        verificationReason: 'Verified free via CentralOps and Google Calendar FreeBusy.'
      };
    });

    const unverifiedCount = participantStatuses.filter((p) => p.status === 'unknown_not_verified').length;
    const allExternalVerified = Boolean(googleFreeBusy.queried) && unverifiedCount === 0;

    // 3. Suggest conflict-free alternative slots using both CentralOps + Google FreeBusy
    const [sh, sm] = String(startTime).split(':').map(Number);
    const [eh, em] = String(endTime).split(':').map(Number);
    const computedDuration = Math.max(15, Math.min(240, Number(durationMinutes) || ((eh * 60 + em) - (sh * 60 + sm)) || 60));

    const pad2 = (n) => String(n).padStart(2, '0');
    const buildWindow = (startMin) => {
      const endMin = startMin + computedDuration;
      return {
        startTime: `${pad2(Math.floor(startMin / 60))}:${pad2(startMin % 60)}`,
        endTime: `${pad2(Math.floor(endMin / 60))}:${pad2(endMin % 60)}`
      };
    };

    const candidateStartMins = [9 * 60 + 30, 11 * 60, 14 * 60, 15 * 60 + 30, 16 * 60 + 30].filter(
      (m) => m + computedDuration <= 18 * 60 + 30
    );

    const evaluateDayWindows = (dayDate, dayMeetingsList, dayBusyList, dayVerified) =>
      candidateStartMins.map((startMin) => {
        const win = buildWindow(startMin);
        const wStartMs = Date.parse(googleCalendarService.localDateTimeToIso(dayDate, win.startTime, tz));
        const wEndMs = Date.parse(googleCalendarService.localDateTimeToIso(dayDate, win.endTime, tz));
        const internalHits = dayMeetingsList.filter((m) => m.startTime < win.endTime && m.endTime > win.startTime);
        const externalHits = dayBusyList.filter((b) => b.startMs < wEndMs && b.endMs > wStartMs);
        const hasConflicts = internalHits.length > 0 || externalHits.length > 0;
        const slotStatus = hasConflicts
          ? 'conflict'
          : dayVerified
            ? 'verified_available'
            : 'unknown_not_verified';
        return {
          date: dayDate,
          startTime: win.startTime,
          endTime: win.endTime,
          timeZone: tz,
          available: hasConflicts ? false : dayVerified ? true : null,
          verified: dayVerified,
          status: slotStatus,
          statusLabel:
            slotStatus === 'conflict'
              ? 'Conflict Detected'
              : slotStatus === 'verified_available'
                ? 'Available (Verified)'
                : 'Unknown / Not Verified (No CentralOps conflict; Google Calendar unverified)',
          conflicts: [
            ...internalHits.map((c) => ({ source: 'centralops', id: c.id, title: c.title, startTime: c.startTime, endTime: c.endTime })),
            ...externalHits.map((b) => ({ source: 'google_calendar', participantName: b.owner.name, start: b.start, end: b.end }))
          ]
        };
      });

    const evaluatedSameDay = evaluateDayWindows(normalizedDate, internalDayMeetings, busyRanges, allExternalVerified);
    let suggestedAlternatives = evaluatedSameDay
      .filter((w) => w.status !== 'conflict' && !(w.startTime === startTime && w.endTime === endTime))
      .slice(0, 4);

    if (suggestedAlternatives.length === 0) {
      const nextDateObj = new Date(`${normalizedDate}T00:00:00Z`);
      nextDateObj.setUTCDate(nextDateObj.getUTCDate() + 1);
      const nextDate = nextDateObj.toISOString().split('T')[0];
      const nextDayInternal = allMeetings.filter(
        (m) =>
          m.status !== 'cancelled' &&
          String(m.id) !== String(excludeMeetingId || '') &&
          this.normalizeDate(m.date) === nextDate &&
          (participantIdSet.has(String(m.organizer)) ||
            (m.participants || []).some((pid) => participantIdSet.has(String(pid))))
      );
      let nextDayBusy = [];
      let nextDayVerified = false;
      if (actorId && googleFreeBusy.queried && typeof googleCalendarService.queryFreeBusy === 'function') {
        try {
          const nextFb = await googleCalendarService.queryFreeBusy(actorId, {
            timeMin: googleCalendarService.localDateTimeToIso(nextDate, '00:00', tz),
            timeMax: googleCalendarService.localDateTimeToIso(nextDate, '23:59', tz),
            emails: allQueryEmails,
            timeZone: tz
          });
          if (nextFb.queried && nextFb.calendars) {
            const nextErrs = Object.keys(nextFb.calendarErrors || {}).length;
            nextDayVerified = nextErrs === 0 && participantListForStatus.every((p) => Boolean(p.email));
            for (const [calKey, intervals] of Object.entries(nextFb.calendars)) {
              const owner = emailToParticipant.get(calKey.toLowerCase()) || { name: calKey, email: calKey };
              for (const interval of intervals || []) {
                const bStartMs = Date.parse(interval.start);
                const bEndMs = Date.parse(interval.end);
                if (!Number.isNaN(bStartMs) && !Number.isNaN(bEndMs)) {
                  nextDayBusy.push({ ...interval, startMs: bStartMs, endMs: bEndMs, owner, calKey });
                }
              }
            }
          }
        } catch {
          // Non-fatal on fallback day lookup
        }
      }
      suggestedAlternatives = evaluateDayWindows(nextDate, nextDayInternal, nextDayBusy, nextDayVerified)
        .filter((w) => w.status !== 'conflict')
        .slice(0, 3);
    }

    const overallStatus =
      conflicts.length > 0
        ? 'conflict'
        : allExternalVerified
          ? 'verified_available'
          : 'unknown_not_verified';

    const overallAvailable =
      overallStatus === 'conflict' ? false : overallStatus === 'verified_available' ? true : null;

    const statusLabel =
      overallStatus === 'conflict'
        ? 'Conflict Detected'
        : overallStatus === 'verified_available'
          ? 'Available (Verified via CentralOps + Google Calendar FreeBusy)'
          : 'Unknown / Not Verified';

    return {
      available: overallAvailable,
      availabilityStatus: overallStatus,
      statusLabel,
      noLocalConflicts: conflicts.length === 0,
      date: normalizedDate,
      startTime,
      endTime,
      timeZone: tz,
      participants: participantDetails,
      participantStatuses,
      attendeesQueried: allQueryEmails,
      conflicts,
      slots: evaluatedSameDay,
      suggestedAlternatives,
      googleFreeBusy: {
        connected: Boolean(googleFreeBusy.connected),
        queried: Boolean(googleFreeBusy.queried),
        freeBusyAuthorized: Boolean(googleFreeBusy.freeBusyAuthorized ?? googleFreeBusy.queried),
        needsReauthorization: Boolean(googleFreeBusy.needsReauthorization),
        status: googleFreeBusy.status || (googleFreeBusy.queried ? 'queried' : 'unknown'),
        missingScopes: googleFreeBusy.missingScopes || [],
        reauthorizationUrl: googleFreeBusy.needsReauthorization ? '/api/meetings/google/oauth/url' : null,
        calendarErrors: calErrors,
        reason: googleFreeBusy.reason || null
      },
      warnings
    };
  }

  async enrichMeetingsWithDetails(meetings) {
    const [employees, users] = await Promise.all([
      dbService.findAll('employees'),
      dbService.findAll('users')
    ]);
    const employeeByUserId = new Map(employees.map((e) => [String(e.userId), e]));
    const userById = new Map(users.map((u) => [String(u.id), u]));

    return meetings.map((raw) => {
      const meeting = this.normalizeMeetingRecord(raw);
      const participantDetails = (meeting.participants || []).map((uid) => {
        const emp = employeeByUserId.get(String(uid));
        const usr = userById.get(String(uid));
        return {
          userId: String(uid),
          name: emp?.name || usr?.name || `User ${uid}`,
          email: emp?.email || usr?.email || null,
          status: emp?.status || (usr?.isActive === false ? 'inactive' : 'active')
        };
      });
      const orgEmp = employeeByUserId.get(String(meeting.organizer));
      const orgUser = userById.get(String(meeting.organizer));
      return {
        ...meeting,
        organizerName: orgEmp?.name || orgUser?.name || `User ${meeting.organizer}`,
        participantDetails
      };
    });
  }

  async createMeeting(meetingData, creatorUser) {
    const createdBy = typeof creatorUser === 'object' ? creatorUser.id : creatorUser;
    const normalizedDate = this.normalizeDate(meetingData.date);
    this.validateTimeRange(meetingData.startTime, meetingData.endTime);
    const timeZone = googleCalendarService.validateTimeZone(meetingData.timeZone);

    await this.enforceManagerParticipantScope(meetingData.participants || [], creatorUser);

    const { activeParticipantIds, attendees, warnings } = await this.resolveParticipantAttendees(
      meetingData.participants || []
    );

    let availability = null;
    if (meetingData.checkAvailability !== false) {
      availability = await this.checkParticipantAvailability(
        {
          date: normalizedDate,
          startTime: meetingData.startTime,
          endTime: meetingData.endTime,
          participantIds: activeParticipantIds,
          timeZone
        },
        creatorUser
      );
      if (!availability.available) {
        const conflictMsg = this.formatAvailabilityConflictMessage(availability);
        if (meetingData.rejectOnConflict === true) {
          const error = new Error(conflictMsg);
          error.statusCode = 409;
          error.data = {
            conflicts: availability.conflicts,
            suggestedAlternatives: availability.suggestedAlternatives
          };
          throw error;
        }
        warnings.push(conflictMsg);
      }
    }

    const syncRequested = meetingData.syncWithGoogle !== false;
    const generateMeet = meetingData.generateMeet !== false;
    const syncRequestId = uuidv4();

    const meetingPayload = {
      title: meetingData.title,
      description: meetingData.description || '',
      date: normalizedDate,
      startTime: meetingData.startTime,
      endTime: meetingData.endTime,
      timeZone,
      location: meetingData.location || 'Virtual',
      organizer: createdBy,
      participants: activeParticipantIds,
      externalAttendees: Array.isArray(meetingData.externalAttendees) ? meetingData.externalAttendees : [],
      reminders: Array.isArray(meetingData.reminders) && meetingData.reminders.length > 0 ? meetingData.reminders : [1440, 60, 15],
      sentReminders: [],
      ...(meetingData.recurrence ? { recurrence: meetingData.recurrence, isRecurring: true } : {}),
      ...(meetingData.seriesId ? { seriesId: meetingData.seriesId } : {}),
      agenda: meetingData.agenda || [],
      notes: meetingData.notes || '',
      status: 'scheduled',
      meetingLink: meetingData.meetingLink || null,
      generateMeet,
      meetStatus: meetingData.meetingLink ? (googleCalendarService.isGoogleMeetUrl(meetingData.meetingLink) ? 'ready' : 'custom') : 'none',
      googleEventId: null,
      googleCalendarId: null,
      googleCalendarHtmlLink: null,
      googleConferenceId: null,
      conferenceRequestId: syncRequestId,
      googleOwnerUserId: String(createdBy),
      syncRequestId,
      syncStatus: syncRequested ? 'PENDING' : 'FAILED',
      syncError: syncRequested ? null : 'Google Calendar synchronization was skipped by user.',
      lastSyncedAt: null
    };

    let createdMeeting = await dbService.create(COLLECTION, meetingPayload);

    if (syncRequested) {
      try {
        const googleStatus = await googleCalendarService.getConnectionStatus(createdBy);
        if (!googleStatus.connected) {
          const reason = googleStatus.configured
            ? 'Google Calendar is not connected for your account. Connect your Google account and retry sync.'
            : `Google Calendar OAuth credentials are not configured (${googleStatus.missingEnvVars.join(', ')}).`;
          createdMeeting = await dbService.update(COLLECTION, createdMeeting.id, {
            syncStatus: 'FAILED',
            syncError: reason,
            ...(createdMeeting.generateMeet !== false && !createdMeeting.meetingLink ? { meetStatus: 'failed' } : {})
          });
          warnings.push(`Internal meeting created. ${reason}`);
        } else {
          const { meetWarning, ...syncFields } = await googleCalendarService.createOrSyncEvent(
            createdBy,
            createdMeeting,
            attendees
          );
          createdMeeting = await dbService.update(COLLECTION, createdMeeting.id, syncFields);
          if (meetWarning) warnings.push(meetWarning);
        }
      } catch (error) {
        createdMeeting = await dbService.update(COLLECTION, createdMeeting.id, {
          syncStatus: 'FAILED',
          syncError: error.message || 'Google Calendar synchronization failed.',
          ...(createdMeeting.generateMeet !== false && !createdMeeting.meetingLink ? { meetStatus: 'failed' } : {})
        });
        warnings.push(`Internal meeting created, but Google Calendar sync failed: ${error.message}`);
      }
    }

    let organizerName = 'Organizer';
    try {
      const orgUser = await dbService.findById('users', createdMeeting.organizer);
      if (orgUser?.name) organizerName = orgUser.name;
    } catch (_) {}

    const meetingUrl = `/meetings?meetingId=${createdMeeting.id}`;
    const hasMeetLink = Boolean(createdMeeting.meetingLink);
    const locationText = hasMeetLink
      ? `Google Meet (${createdMeeting.meetingLink})`
      : createdMeeting.location || 'See meeting details';

    for (const participantId of activeParticipantIds) {
      notificationService.createNotification(participantId, {
        type: 'info',
        category: 'meeting',
        priority: 'normal',
        title: `New Meeting Scheduled: ${createdMeeting.title}`,
        message: `Organizer: ${organizerName} · ${createdMeeting.date} at ${createdMeeting.startTime}–${createdMeeting.endTime} · ${locationText}`,
        actionUrl: meetingUrl,
        actions: [
          { label: 'VIEW MEETING', action: 'navigate', url: meetingUrl },
          ...(hasMeetLink ? [{ label: 'JOIN MEETING', action: 'external_link', url: createdMeeting.meetingLink }] : []),
          ...(createdMeeting.googleCalendarHtmlLink
            ? [{ label: 'ADD TO CALENDAR', action: 'external_link', url: createdMeeting.googleCalendarHtmlLink }]
            : [])
        ],
        sender: { id: String(createdMeeting.organizer), name: organizerName },
        idempotencyKey: `meeting_created:${createdMeeting.id}:${participantId}`,
        metadata: {
          meetingId: String(createdMeeting.id),
          meetingLink: createdMeeting.meetingLink || null,
          googleCalendarHtmlLink: createdMeeting.googleCalendarHtmlLink || null,
          location: createdMeeting.location || null,
          date: createdMeeting.date,
          startTime: createdMeeting.startTime,
          endTime: createdMeeting.endTime
        }
      }).catch(() => {});
    }

    await auditService.log({
      action: 'MEETING_CREATED',
      performedBy: createdBy,
      targetResource: 'meetings',
      targetId: createdMeeting.id,
      details: {
        title: createdMeeting.title,
        date: createdMeeting.date,
        syncStatus: createdMeeting.syncStatus,
        googleEventId: createdMeeting.googleEventId
      }
    });

    const [enriched] = await this.enrichMeetingsWithDetails([createdMeeting]);
    return { meeting: enriched, warnings, ...(availability ? { availability } : {}) };
  }

  async getAllMeetings(filters = {}, requestingUser = null) {
    let meetings = await dbService.findAll(COLLECTION);

    if (requestingUser && requestingUser.role !== 'admin') {
      meetings = meetings.filter(
        (m) =>
          String(m.organizer) === String(requestingUser.id) ||
          (m.participants || []).map(String).includes(String(requestingUser.id))
      );
    }

    if (filters.organizer) {
      meetings = meetings.filter((m) => String(m.organizer) === String(filters.organizer));
    }

    if (filters.participant) {
      meetings = meetings.filter((m) =>
        (m.participants || []).map(String).includes(String(filters.participant))
      );
    }

    if (filters.status) {
      meetings = meetings.filter((m) => m.status === filters.status);
    }

    if (filters.date) {
      meetings = meetings.filter((m) => this.normalizeDate(m.date) === this.normalizeDate(filters.date));
    }

    meetings.sort((a, b) => {
      const dateTimeA = new Date(`${this.normalizeDate(a.date)}T${a.startTime}`);
      const dateTimeB = new Date(`${this.normalizeDate(b.date)}T${b.startTime}`);
      return dateTimeA - dateTimeB;
    });

    return this.enrichMeetingsWithDetails(meetings);
  }

  async getMeetingById(id) {
    const meeting = await dbService.findById(COLLECTION, id);

    if (!meeting) {
      const error = new Error('Meeting not found');
      error.statusCode = 404;
      throw error;
    }

    return meeting;
  }

  async getMeetingByIdForUser(id, requestingUser) {
    let meeting = await this.getMeetingById(id);
    const isAdmin = requestingUser.role === 'admin';
    const isOrganizer = String(meeting.organizer) === String(requestingUser.id);
    const isAssigned = (meeting.participants || []).map(String).includes(String(requestingUser.id));

    if (!isAdmin && !isOrganizer && !isAssigned) {
      const error = new Error('You are not authorized to view this meeting');
      error.statusCode = 403;
      throw error;
    }

    if (meeting.googleEventId && meeting.meetStatus === 'pending' && meeting.status !== 'cancelled') {
      try {
        const ownerId = meeting.googleOwnerUserId || meeting.organizer;
        const conf = await googleCalendarService.getEventConferenceDetails(ownerId, meeting);
        if (conf.meetStatus === 'ready' && conf.meetUrl) {
          meeting = await dbService.update(COLLECTION, id, {
            meetingLink: conf.meetUrl,
            meetStatus: 'ready',
            googleConferenceId: conf.googleConferenceId || meeting.googleConferenceId || null,
            lastSyncedAt: new Date().toISOString()
          });
        } else if (conf.meetStatus === 'failed') {
          meeting = await dbService.update(COLLECTION, id, { meetStatus: 'failed' });
        }
      } catch {
        // Non-fatal: return existing record if Google refresh fails transiently
      }
    }

    const [enriched] = await this.enrichMeetingsWithDetails([meeting]);
    return enriched;
  }

  async retryCalendarSync(id, actingUser) {
    const actorId = typeof actingUser === 'object' ? actingUser.id : actingUser;
    const existing = await this.getMeetingById(id);
    this.assertCanModifyMeeting(existing, actingUser);

    if (existing.status === 'cancelled') {
      const error = new Error('Cannot synchronize a cancelled meeting to Google Calendar');
      error.statusCode = 400;
      throw error;
    }

    let calendarOwnerId = existing.googleOwnerUserId || existing.organizer || actorId;
    if (actingUser?.role === 'manager') {
      if (String(calendarOwnerId) !== String(actorId)) {
        const error = new Error('Cannot sync using another manager’s Google account');
        error.statusCode = 403;
        throw error;
      }
      calendarOwnerId = actorId;
    } else if (actingUser?.role === 'admin' && String(calendarOwnerId) !== String(actorId)) {
      const ownerStatus = await googleCalendarService.getConnectionStatus(calendarOwnerId);
      if (!ownerStatus.connected && !existing.googleEventId) {
        const adminStatus = await googleCalendarService.getConnectionStatus(actorId);
        if (adminStatus.connected) {
          calendarOwnerId = actorId;
        }
      }
    }

    const googleStatus = await googleCalendarService.getConnectionStatus(calendarOwnerId);
    if (!googleStatus.connected) {
      const reason = googleStatus.configured
        ? 'Google Calendar is not connected for this user account. Connect Google Calendar and retry sync.'
        : `Google Calendar OAuth credentials are not configured (${googleStatus.missingEnvVars.join(', ')}).`;
      const updated = await dbService.update(COLLECTION, id, {
        syncStatus: 'FAILED',
        syncError: reason,
        ...(existing.generateMeet !== false && !existing.meetingLink ? { meetStatus: 'failed' } : {})
      });
      const [enriched] = await this.enrichMeetingsWithDetails([updated]);
      const error = new Error(reason);
      error.statusCode = 401;
      error.data = { meeting: enriched, warnings: [] };
      throw error;
    }

    const syncRequestId = existing.syncRequestId || uuidv4();
    await dbService.update(COLLECTION, id, {
      syncRequestId,
      syncStatus: 'PENDING',
      syncError: null
    });

    const { activeParticipantIds, attendees, warnings } = await this.resolveParticipantAttendees(
      existing.participants || []
    );

    const meetingForSync = {
      ...existing,
      date: this.normalizeDate(existing.date),
      timeZone: existing.timeZone || googleCalendarService.getOAuthConfig().defaultTimeZone || 'UTC',
      participants: activeParticipantIds,
      syncRequestId
    };

    try {
      const { meetWarning, ...syncFields } = await googleCalendarService.createOrSyncEvent(
        calendarOwnerId,
        meetingForSync,
        attendees
      );
      if (meetWarning) warnings.push(meetWarning);
      const updated = await dbService.update(COLLECTION, id, {
        ...syncFields,
        participants: activeParticipantIds
      });

      await auditService.log({
        action: 'MEETING_CALENDAR_SYNCED',
        performedBy: actorId,
        targetResource: 'meetings',
        targetId: id,
        details: { syncStatus: updated.syncStatus, googleEventId: updated.googleEventId }
      });

      const [enriched] = await this.enrichMeetingsWithDetails([updated]);
      return { meeting: enriched, warnings };
    } catch (error) {
      const updated = await dbService.update(COLLECTION, id, {
        syncStatus: 'FAILED',
        syncError: error.message || 'Google Calendar synchronization failed.',
        ...(existing.generateMeet !== false && !existing.meetingLink ? { meetStatus: 'failed' } : {})
      });
      const [enriched] = await this.enrichMeetingsWithDetails([updated]);
      const err = new Error(error.message || 'Google Calendar synchronization failed');
      err.statusCode = error.statusCode || 502;
      err.data = { meeting: enriched, warnings };
      throw err;
    }
  }

  async updateMeeting(id, updates, actingUser) {
    const updatedBy = typeof actingUser === 'object' ? actingUser.id : actingUser;
    const existing = await this.getMeetingById(id);
    this.assertCanModifyMeeting(existing, actingUser);

    const warnings = [];
    const safeUpdates = { ...updates };
    const checkAvailabilityFlag = safeUpdates.checkAvailability !== false;
    const rejectOnConflictFlag = safeUpdates.rejectOnConflict === true;

    delete safeUpdates.id;
    delete safeUpdates.createdAt;
    delete safeUpdates.organizer;
    delete safeUpdates.googleOwnerUserId;
    delete safeUpdates.checkAvailability;
    delete safeUpdates.rejectOnConflict;

    if (safeUpdates.date !== undefined) {
      safeUpdates.date = this.normalizeDate(safeUpdates.date);
    }
    const nextDate = safeUpdates.date ?? this.normalizeDate(existing.date);
    const nextStart = safeUpdates.startTime ?? existing.startTime;
    const nextEnd = safeUpdates.endTime ?? existing.endTime;
    this.validateTimeRange(nextStart, nextEnd);

    if (safeUpdates.timeZone !== undefined) {
      safeUpdates.timeZone = googleCalendarService.validateTimeZone(safeUpdates.timeZone);
    }
    const nextTimeZone = safeUpdates.timeZone || existing.timeZone || googleCalendarService.getOAuthConfig().defaultTimeZone || 'UTC';

    let attendees = [];
    let effectiveParticipantIds = existing.participants || [];
    if (safeUpdates.participants !== undefined) {
      await this.enforceManagerParticipantScope(safeUpdates.participants, actingUser);
      const resolved = await this.resolveParticipantAttendees(safeUpdates.participants);
      safeUpdates.participants = resolved.activeParticipantIds;
      effectiveParticipantIds = resolved.activeParticipantIds;
      attendees = resolved.attendees;
      warnings.push(...resolved.warnings);
    } else {
      const resolved = await this.resolveParticipantAttendees(existing.participants || []);
      effectiveParticipantIds = resolved.activeParticipantIds;
      attendees = resolved.attendees;
      warnings.push(...resolved.warnings);
    }

    const scheduleChanged =
      safeUpdates.status !== 'cancelled' &&
      (safeUpdates.date !== undefined ||
        safeUpdates.startTime !== undefined ||
        safeUpdates.endTime !== undefined ||
        safeUpdates.participants !== undefined);

    if (scheduleChanged && checkAvailabilityFlag) {
      const availability = await this.checkParticipantAvailability(
        {
          date: nextDate,
          startTime: nextStart,
          endTime: nextEnd,
          participantIds: effectiveParticipantIds,
          timeZone: nextTimeZone,
          excludeMeetingId: id
        },
        actingUser
      );
      if (!availability.available) {
        const conflictMsg = this.formatAvailabilityConflictMessage(availability);
        if (rejectOnConflictFlag) {
          const error = new Error(conflictMsg);
          error.statusCode = 409;
          error.data = {
            conflicts: availability.conflicts,
            suggestedAlternatives: availability.suggestedAlternatives
          };
          throw error;
        }
        warnings.push(conflictMsg);
      }
    }

    let updatedMeeting = await dbService.update(COLLECTION, id, safeUpdates);
    const calendarOwnerId = existing.googleOwnerUserId || existing.organizer;

    if (safeUpdates.status === 'cancelled' && existing.googleEventId) {
      try {
        await googleCalendarService.deleteCalendarEvent(calendarOwnerId, existing);
        updatedMeeting = await dbService.update(COLLECTION, id, {
          googleEventId: null,
          googleCalendarHtmlLink: null,
          googleConferenceId: null,
          meetingLink: null,
          meetStatus: 'none',
          syncStatus: 'SYNCED',
          syncError: null,
          lastSyncedAt: new Date().toISOString()
        });
      } catch (error) {
        updatedMeeting = await dbService.update(COLLECTION, id, {
          syncStatus: 'FAILED',
          syncError: error.message
        });
        warnings.push(`Meeting cancelled in CentralOps, but Google Calendar cancellation failed: ${error.message}`);
      }
    } else if (safeUpdates.status === 'cancelled') {
      updatedMeeting = await dbService.update(COLLECTION, id, {
        meetingLink: null,
        meetStatus: 'none'
      });
    } else if (updatedMeeting.status !== 'cancelled' && (existing.googleEventId || safeUpdates.syncWithGoogle === true)) {
      try {
        await dbService.update(COLLECTION, id, { syncStatus: 'PENDING' });
        const ownerForSync = existing.googleEventId ? calendarOwnerId : (calendarOwnerId || updatedBy);
        const { meetWarning, ...syncFields } = await googleCalendarService.updateCalendarEvent(
          ownerForSync,
          updatedMeeting,
          attendees
        );
        if (meetWarning) warnings.push(meetWarning);
        updatedMeeting = await dbService.update(COLLECTION, id, syncFields);
      } catch (error) {
        updatedMeeting = await dbService.update(COLLECTION, id, {
          syncStatus: 'FAILED',
          syncError: error.message
        });
        warnings.push(`Meeting updated in CentralOps, but Google Calendar update failed: ${error.message}`);
      }
    }

    await auditService.log({
      action: 'MEETING_UPDATED',
      performedBy: updatedBy,
      targetResource: 'meetings',
      targetId: id,
      details: { updates: safeUpdates }
    });

    // Dispatch meeting update / reschedule / cancel / location / description notifications
    const notifyTargets = Array.from(
      new Set([...(updatedMeeting.participants || []), updatedMeeting.organizer].map(String).filter(Boolean))
    ).filter((uid) => uid !== String(updatedBy));

    const meetingUrl = `/meetings?meetingId=${id}`;
    if (safeUpdates.status === 'cancelled' && existing.status !== 'cancelled') {
      notificationService.createNotificationsForUsers(notifyTargets, {
        type: 'warning',
        category: 'meeting',
        priority: 'high',
        title: `Meeting Cancelled: ${updatedMeeting.title}`,
        message: `"${updatedMeeting.title}" scheduled for ${updatedMeeting.date} at ${updatedMeeting.startTime} has been cancelled.`,
        actionUrl: meetingUrl,
        idempotencyKey: `meeting_cancelled:${id}`,
        metadata: { meetingId: String(id) }
      }).catch(() => {});
    } else {
      const timeChanged =
        (safeUpdates.date !== undefined && safeUpdates.date !== existing.date) ||
        (safeUpdates.startTime !== undefined && safeUpdates.startTime !== existing.startTime) ||
        (safeUpdates.endTime !== undefined && safeUpdates.endTime !== existing.endTime);
      const locChanged = safeUpdates.location !== undefined && safeUpdates.location !== existing.location;
      const descChanged = safeUpdates.description !== undefined && safeUpdates.description !== existing.description;

      if (timeChanged) {
        notificationService.createNotificationsForUsers(notifyTargets, {
          type: 'warning',
          category: 'meeting',
          priority: 'high',
          title: `Meeting Rescheduled: ${updatedMeeting.title}`,
          message: `"${updatedMeeting.title}" moved to ${updatedMeeting.date} at ${updatedMeeting.startTime}–${updatedMeeting.endTime}.`,
          actionUrl: meetingUrl,
          actions: [
            { label: 'VIEW MEETING', action: 'navigate', url: meetingUrl },
            ...(updatedMeeting.meetingLink
              ? [{ label: 'JOIN MEETING', action: 'external_link', url: updatedMeeting.meetingLink }]
              : [])
          ],
          idempotencyKey: `meeting_rescheduled:${id}:${updatedMeeting.date}:${updatedMeeting.startTime}`,
          metadata: { meetingId: String(id), meetingLink: updatedMeeting.meetingLink || null }
        }).catch(() => {});
      } else if (locChanged) {
        notificationService.createNotificationsForUsers(notifyTargets, {
          type: 'info',
          category: 'meeting',
          priority: 'high',
          title: `Meeting Location Changed: ${updatedMeeting.title}`,
          message: `New location for "${updatedMeeting.title}": ${updatedMeeting.location || 'Updated'}`,
          actionUrl: meetingUrl,
          idempotencyKey: `meeting_loc:${id}:${updatedMeeting.updatedAt}`,
          metadata: { meetingId: String(id), location: updatedMeeting.location }
        }).catch(() => {});
      } else if (descChanged) {
        notificationService.createNotificationsForUsers(notifyTargets, {
          type: 'info',
          category: 'meeting',
          priority: 'normal',
          title: `Meeting Updated: ${updatedMeeting.title}`,
          message: `Description/agenda updated for "${updatedMeeting.title}" on ${updatedMeeting.date}.`,
          actionUrl: meetingUrl,
          idempotencyKey: `meeting_desc:${id}:${updatedMeeting.updatedAt}`,
          metadata: { meetingId: String(id) }
        }).catch(() => {});
      }
    }

    const [enriched] = await this.enrichMeetingsWithDetails([updatedMeeting]);
    return { meeting: enriched, warnings };
  }

  async deleteMeeting(id, actingUser) {
    const deletedBy = typeof actingUser === 'object' ? actingUser.id : actingUser;
    const meeting = await this.getMeetingById(id);
    this.assertCanModifyMeeting(meeting, actingUser);

    const warnings = [];
    const calendarOwnerId = meeting.googleOwnerUserId || meeting.organizer;

    if (meeting.googleEventId) {
      try {
        await googleCalendarService.deleteCalendarEvent(calendarOwnerId, meeting);
      } catch (error) {
        warnings.push(`Removed from CentralOps, but Google Calendar event deletion failed: ${error.message}`);
      }
    }

    await dbService.delete(COLLECTION, id);

    const notifyTargets = Array.from(
      new Set([...(meeting.participants || []), meeting.organizer].map(String).filter(Boolean))
    ).filter((uid) => uid !== String(deletedBy));
    if (notifyTargets.length > 0) {
      notificationService.createNotificationsForUsers(notifyTargets, {
        type: 'warning',
        category: 'meeting',
        priority: 'high',
        title: `Meeting Cancelled: ${meeting.title}`,
        message: `"${meeting.title}" on ${meeting.date} at ${meeting.startTime} has been cancelled.`,
        actionUrl: '/meetings',
        idempotencyKey: `meeting_deleted:${id}`,
        metadata: { meetingId: String(id) }
      }).catch(() => {});
    }

    await auditService.log({
      action: 'MEETING_DELETED',
      performedBy: deletedBy,
      targetResource: 'meetings',
      targetId: id,
      details: { title: meeting.title, googleEventId: meeting.googleEventId || null }
    });

    return { message: 'Meeting deleted successfully', warnings };
  }

  async getUserMeetings(userId) {
    const meetings = await dbService.findAll(COLLECTION);

    const userMeetings = meetings.filter(
      (m) =>
        String(m.organizer) === String(userId) ||
        (m.participants || []).map(String).includes(String(userId))
    );

    userMeetings.sort((a, b) => {
      const dateTimeA = new Date(`${this.normalizeDate(a.date)}T${a.startTime}`);
      const dateTimeB = new Date(`${this.normalizeDate(b.date)}T${b.startTime}`);
      return dateTimeA - dateTimeB;
    });

    return this.enrichMeetingsWithDetails(userMeetings);
  }

  async getUpcomingMeetings(userId) {
    const now = new Date();
    const meetings = await this.getUserMeetings(userId);

    return meetings.filter((m) => {
      const meetingDateTime = new Date(`${this.normalizeDate(m.date)}T${m.startTime}`);
      return meetingDateTime > now && m.status === 'scheduled';
    });
  }

  /**
   * Two-way incremental sync: pulls Google Calendar changes and reconciles them into CentralOps.
   */
  async syncFromGoogleCalendar(userId, options = {}) {
    const changes = await googleCalendarService.listCalendarChanges(userId, options);
    const allMeetings = await dbService.findAll(COLLECTION);

    const updatedMeetings = [];
    const cancelledMeetings = [];

    for (const ev of changes.items || []) {
      const priv = ev?.extendedProperties?.private || {};
      const matched = allMeetings.find(
        (m) =>
          (ev.id && m.googleEventId && String(m.googleEventId) === String(ev.id)) ||
          (priv.centralOpsMeetingId && String(m.id) === String(priv.centralOpsMeetingId)) ||
          (priv.centralOpsSyncId && m.syncRequestId && String(m.syncRequestId) === String(priv.centralOpsSyncId))
      );

      if (!matched) continue;

      if (ev.status === 'cancelled' && matched.status !== 'cancelled') {
        const updated = await dbService.update(COLLECTION, matched.id, {
          status: 'cancelled',
          syncStatus: 'SYNCED',
          syncError: null,
          lastSyncedAt: new Date().toISOString()
        });
        cancelledMeetings.push(updated);
        for (const pid of matched.participants || []) {
          notificationService.createNotification(pid, {
            type: 'warning',
            category: 'meeting',
            title: 'Meeting cancelled via Google Calendar',
            message: `"${matched.title}" on ${matched.date} at ${matched.startTime} was cancelled in Google Calendar.`
          }).catch(() => {});
        }
        await auditService.log({
          action: 'MEETING_SYNCED_FROM_GOOGLE',
          performedBy: userId,
          targetResource: 'meetings',
          targetId: matched.id,
          details: { change: 'cancelled', googleEventId: ev.id }
        });
        continue;
      }

      if (ev.status && ev.status !== 'cancelled') {
        const patch = {
          syncStatus: 'SYNCED',
          syncError: null,
          lastSyncedAt: new Date().toISOString(),
          ...(ev.htmlLink ? { googleCalendarHtmlLink: ev.htmlLink } : {})
        };
        let changed = false;

        if (ev.summary && ev.summary !== matched.title) {
          patch.title = ev.summary;
          changed = true;
        }
        if (ev.location && ev.location !== matched.location) {
          patch.location = ev.location;
          changed = true;
        }
        if (ev.start?.dateTime && ev.end?.dateTime) {
          const newDate = String(ev.start.dateTime).slice(0, 10);
          const newStart = String(ev.start.dateTime).slice(11, 16);
          const newEnd = String(ev.end.dateTime).slice(11, 16);
          if (newDate !== matched.date || newStart !== matched.startTime || newEnd !== matched.endTime) {
            patch.date = newDate;
            patch.startTime = newStart;
            patch.endTime = newEnd;
            changed = true;
          }
        }
        const meetDetails = googleCalendarService.extractMeetDetails(ev);
        if (meetDetails.meetUrl && meetDetails.meetUrl !== matched.meetingLink) {
          patch.meetingLink = meetDetails.meetUrl;
          patch.meetStatus = 'ready';
          changed = true;
        }

        if (changed) {
          const updated = await dbService.update(COLLECTION, matched.id, patch);
          updatedMeetings.push(updated);
          for (const pid of matched.participants || []) {
            notificationService.createNotification(pid, {
              type: 'info',
              category: 'meeting',
              title: 'Meeting updated via Google Calendar',
              message: `"${updated.title}" was updated in Google Calendar (${updated.date} ${updated.startTime}–${updated.endTime}).`
            }).catch(() => {});
          }
          await auditService.log({
            action: 'MEETING_SYNCED_FROM_GOOGLE',
            performedBy: userId,
            targetResource: 'meetings',
            targetId: matched.id,
            details: { change: 'updated', googleEventId: ev.id, fields: Object.keys(patch) }
          });
        }
      }
    }

    return {
      syncedCount: updatedMeetings.length + cancelledMeetings.length,
      updatedMeetings,
      cancelledMeetings,
      nextSyncToken: changes.nextSyncToken || null,
      fullSyncPerformed: Boolean(changes.fullSyncPerformed),
      recoveredFromExpiredSyncToken: Boolean(changes.recoveredFromExpiredSyncToken)
    };
  }

  /**
   * Verifies that a meeting exists in both CentralOps and Google Calendar.
   */
  async verifyMeetingSync(meetingId, actingUser) {
    const meeting = await this.getMeetingByIdForUser(meetingId, actingUser);
    const ownerUserId = meeting.googleOwnerUserId || meeting.organizer || actingUser.id;
    let googleCheck;
    try {
      googleCheck = await googleCalendarService.verifyEventExists(ownerUserId, meeting);
    } catch (err) {
      googleCheck = {
        existsInCentralOps: true,
        existsInGoogleCalendar: false,
        reason: err.message || 'Failed to verify Google Calendar event.'
      };
    }

    return {
      meetingId: String(meeting.id),
      title: meeting.title,
      date: meeting.date,
      startTime: meeting.startTime,
      endTime: meeting.endTime,
      syncStatus: meeting.syncStatus,
      meetStatus: meeting.meetStatus,
      meetingLink: meeting.meetingLink || null,
      ...googleCheck
    };
  }

  /**
   * Adds or removes participants on an existing meeting and synchronizes Google Calendar + notifications.
   */
  async updateMeetingParticipants(meetingId, { addUserIds = [], removeUserIds = [], addEmails = [] } = {}, actingUser) {
    const existing = await this.getMeetingById(meetingId);
    if (actingUser.role === 'manager' && String(existing.organizer) !== String(actingUser.id)) {
      const error = new Error('You can only update participants for meetings you organized');
      error.statusCode = 403;
      throw error;
    }

    const currentIds = new Set((existing.participants || []).map(String));
    const addedIds = [];
    const removedIds = [];

    for (const uid of addUserIds) {
      const s = String(uid);
      if (!currentIds.has(s)) {
        currentIds.add(s);
        addedIds.push(s);
      }
    }
    for (const uid of removeUserIds) {
      const s = String(uid);
      if (currentIds.has(s)) {
        currentIds.delete(s);
        removedIds.push(s);
      }
    }

    const nextIds = Array.from(currentIds);
    await this.enforceManagerParticipantScope(nextIds, actingUser);

    const validExtraEmails = (addEmails || [])
      .map((e) => String(e || '').trim().toLowerCase())
      .filter((e) => EMAIL_REGEX.test(e));
    const nextExternal = Array.from(new Set([...(existing.externalAttendees || []), ...validExtraEmails]));

    const result = await this.updateMeeting(
      meetingId,
      { participants: nextIds, externalAttendees: nextExternal },
      actingUser
    );

    for (const uid of addedIds) {
      notificationService.createNotification(uid, {
        type: 'info',
        category: 'meeting',
        title: 'Added to meeting',
        message: `You were added to "${existing.title}" on ${existing.date} at ${existing.startTime}${result.meeting.meetingLink ? ` · Meet: ${result.meeting.meetingLink}` : ''}.`
      }).catch(() => {});
    }
    for (const uid of removedIds) {
      notificationService.createNotification(uid, {
        type: 'info',
        category: 'meeting',
        title: 'Removed from meeting',
        message: `You were removed from "${existing.title}" on ${existing.date}.`
      }).catch(() => {});
    }

    return { ...result, addedIds, removedIds };
  }
}

module.exports = new MeetingService();
