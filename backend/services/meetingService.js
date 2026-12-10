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

    for (const participantId of activeParticipantIds) {
      notificationService.createNotification(participantId, {
        type: 'info',
        category: 'meeting',
        title: 'New meeting invitation',
        message: `"${createdMeeting.title}" on ${new Date(createdMeeting.date).toLocaleDateString()} at ${createdMeeting.startTime}`,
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
    return { meeting: enriched, warnings };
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

    delete safeUpdates.id;
    delete safeUpdates.createdAt;
    delete safeUpdates.organizer;
    delete safeUpdates.googleOwnerUserId;

    if (safeUpdates.date !== undefined) {
      safeUpdates.date = this.normalizeDate(safeUpdates.date);
    }
    const nextStart = safeUpdates.startTime ?? existing.startTime;
    const nextEnd = safeUpdates.endTime ?? existing.endTime;
    this.validateTimeRange(nextStart, nextEnd);

    if (safeUpdates.timeZone !== undefined) {
      safeUpdates.timeZone = googleCalendarService.validateTimeZone(safeUpdates.timeZone);
    }

    let attendees = [];
    if (safeUpdates.participants !== undefined) {
      await this.enforceManagerParticipantScope(safeUpdates.participants, actingUser);
      const resolved = await this.resolveParticipantAttendees(safeUpdates.participants);
      safeUpdates.participants = resolved.activeParticipantIds;
      attendees = resolved.attendees;
      warnings.push(...resolved.warnings);
    } else {
      const resolved = await this.resolveParticipantAttendees(existing.participants || []);
      attendees = resolved.attendees;
      warnings.push(...resolved.warnings);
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
}

module.exports = new MeetingService();
