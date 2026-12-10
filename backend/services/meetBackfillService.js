const { v4: uuidv4 } = require('uuid');
const dbService = require('../utils/dbService');
const auditService = require('./auditService');
const meetingService = require('./meetingService');
const googleCalendarService = require('./googleCalendarService');

const COLLECTION = 'meetings';
const PLACEHOLDER_LINK_RE = /centralops\.com|example\.com/i;

function getLocalTodayYMD(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientGoogleError(error) {
  const status = Number(error?.statusCode || error?.code || error?.response?.status || 0);
  if ([429, 500, 502, 503, 504].includes(status)) return true;
  const code = String(error?.code || '').toUpperCase();
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND'].includes(code)) return true;
  const msg = String(error?.message || '').toLowerCase();
  return /rate\s*limit|quota|timeout|temporarily unavailable|try again/.test(msg);
}

async function withRetry(fn, { maxAttempts = 3, baseDelayMs = 600 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isTransientGoogleError(error)) {
        throw error;
      }
      await sleep(baseDelayMs * attempt);
    }
  }
  throw lastError;
}

class MeetBackfillService {
  classifyMeeting(meeting, { includePast = false, todayYMD = getLocalTodayYMD() } = {}) {
    if (googleCalendarService.isGoogleMeetUrl(meeting.meetingLink)) {
      return { eligible: false, category: 'alreadyLinked', reason: 'Already has a valid Google Meet link' };
    }

    if (meeting.status !== 'scheduled') {
      return {
        eligible: false,
        category: 'skippedNonScheduled',
        reason: `Status is "${meeting.status || 'unknown'}"`
      };
    }

    const normalizedDate = meetingService.normalizeDate(meeting.date);
    if (!includePast && normalizedDate && normalizedDate < todayYMD) {
      return {
        eligible: false,
        category: 'skippedHistorical',
        reason: `Historical date ${normalizedDate} is before ${todayYMD}`
      };
    }

    const hasCustomExternalLink =
      Boolean(meeting.meetingLink) &&
      !PLACEHOLDER_LINK_RE.test(String(meeting.meetingLink)) &&
      meeting.generateMeet === false;

    if (hasCustomExternalLink) {
      return {
        eligible: false,
        category: 'skippedCustomLink',
        reason: 'Has explicit custom meeting link with generateMeet=false'
      };
    }

    return { eligible: true, category: 'eligible', reason: null };
  }

  async resolveConnectedUsers(users = []) {
    const tokenUsers = await googleCalendarService.readAllUserTokens();
    const candidateIds = Object.keys(tokenUsers || {});
    const connectedIds = new Set();

    for (const userId of candidateIds) {
      try {
        const status = await googleCalendarService.getConnectionStatus(userId, { verify: true });
        if (status?.connected) {
          connectedIds.add(String(userId));
        }
      } catch {
        // Invalid/revoked accounts remain excluded
      }
    }

    const adminIds = (users || [])
      .filter((u) => u.role === 'admin' && u.isActive !== false && connectedIds.has(String(u.id)))
      .map((u) => String(u.id));

    return { connectedIds, adminIds };
  }

  pickCalendarOwnerId(meeting, { connectedIds, adminIds }) {
    if (meeting.googleEventId) {
      const boundOwner = String(meeting.googleOwnerUserId || meeting.organizer || '');
      if (boundOwner && connectedIds.has(boundOwner)) {
        return { ownerId: boundOwner, usedFallback: false };
      }
      return {
        ownerId: null,
        error: `Existing Google Calendar event (${meeting.googleEventId}) owner user "${boundOwner}" is not connected`
      };
    }

    const preferredCandidates = [
      meeting.googleOwnerUserId ? String(meeting.googleOwnerUserId) : null,
      meeting.organizer ? String(meeting.organizer) : null
    ].filter(Boolean);

    for (const uid of preferredCandidates) {
      if (connectedIds.has(uid)) {
        return { ownerId: uid, usedFallback: false };
      }
    }

    if (adminIds.length > 0) {
      return { ownerId: adminIds[0], usedFallback: true };
    }

    const connectedParticipant = (meeting.participants || []).map(String).find((id) => connectedIds.has(id));
    if (connectedParticipant) {
      return { ownerId: connectedParticipant, usedFallback: true };
    }

    return {
      ownerId: null,
      error: `No connected Google Calendar account found for organizer "${meeting.organizer}" or any admin/participant`
    };
  }

  async pollPendingConference(ownerId, meeting, { attempts = 3, delayMs = 1500 } = {}) {
    let latest = {
      meetUrl: meeting.meetingLink || null,
      meetStatus: meeting.meetStatus || 'pending',
      googleConferenceId: meeting.googleConferenceId || null
    };

    for (let i = 0; i < attempts; i += 1) {
      await sleep(delayMs);
      try {
        const conf = await googleCalendarService.getEventConferenceDetails(ownerId, meeting);
        if (conf?.meetUrl && googleCalendarService.isGoogleMeetUrl(conf.meetUrl)) {
          return {
            meetUrl: conf.meetUrl,
            meetStatus: 'ready',
            googleConferenceId: conf.googleConferenceId || latest.googleConferenceId || null
          };
        }
        if (conf?.meetStatus === 'failed') {
          return {
            meetUrl: null,
            meetStatus: 'failed',
            googleConferenceId: latest.googleConferenceId || null
          };
        }
      } catch {
        // Retry next poll interval
      }
    }

    return latest;
  }

  async backfillScheduledMeetings({
    dryRun = false,
    includePast = false,
    todayYMD = getLocalTodayYMD(),
    maxRetries = 3,
    retryDelayMs = 600,
    pendingPollAttempts = 3,
    pendingPollDelayMs = 1500,
    logger = console
  } = {}) {
    const allMeetings = await dbService.findAll(COLLECTION);
    const allUsers = await dbService.findAll('users');
    const { connectedIds, adminIds } = await this.resolveConnectedUsers(allUsers);

    const summary = {
      totalChecked: allMeetings.length,
      eligible: 0,
      updated: 0,
      alreadyLinked: 0,
      pending: 0,
      skippedNonScheduled: 0,
      skippedHistorical: 0,
      skippedCustomLink: 0,
      failed: 0,
      dryRun: Boolean(dryRun),
      uniqueMeetUrls: [],
      results: []
    };

    const seenMeetUrls = new Set();

    for (const m of allMeetings) {
      if (googleCalendarService.isGoogleMeetUrl(m.meetingLink)) {
        seenMeetUrls.add(String(m.meetingLink).trim());
      }
    }

    for (const meeting of allMeetings) {
      const classification = this.classifyMeeting(meeting, { includePast, todayYMD });
      if (!classification.eligible) {
        summary[classification.category] = (summary[classification.category] || 0) + 1;
        summary.results.push({
          id: meeting.id,
          title: meeting.title,
          date: meetingService.normalizeDate(meeting.date),
          status: meeting.status,
          outcome: classification.category,
          reason: classification.reason,
          meetingLink: meeting.meetingLink || null,
          googleEventId: meeting.googleEventId || null
        });
        continue;
      }

      summary.eligible += 1;

      const ownerResolution = this.pickCalendarOwnerId(meeting, { connectedIds, adminIds });
      if (!ownerResolution.ownerId) {
        summary.failed += 1;
        if (!dryRun) {
          await dbService.update(COLLECTION, meeting.id, {
            syncStatus: 'FAILED',
            meetStatus: 'failed',
            syncError: ownerResolution.error
          });
        }
        logger.error(`[Backfill][FAIL] Meeting #${meeting.id} ("${meeting.title}"): ${ownerResolution.error}`);
        summary.results.push({
          id: meeting.id,
          title: meeting.title,
          date: meetingService.normalizeDate(meeting.date),
          status: meeting.status,
          outcome: 'failed',
          error: ownerResolution.error
        });
        continue;
      }

      if (dryRun) {
        summary.results.push({
          id: meeting.id,
          title: meeting.title,
          date: meetingService.normalizeDate(meeting.date),
          status: meeting.status,
          outcome: 'dryRunEligible',
          calendarOwnerUserId: ownerResolution.ownerId,
          usedFallbackOwner: ownerResolution.usedFallback
        });
        continue;
      }

      const ownerId = ownerResolution.ownerId;
      const syncRequestId = meeting.syncRequestId || uuidv4();
      const conferenceRequestId = meeting.conferenceRequestId || syncRequestId;

      // Persist deterministic idempotency keys before external API call to avoid duplicates on crash/retry
      const prepared = await dbService.update(COLLECTION, meeting.id, {
        syncRequestId,
        conferenceRequestId,
        generateMeet: true,
        syncWithGoogle: true,
        googleOwnerUserId: ownerId
      });

      const meetingForSync = {
        ...prepared,
        date: meetingService.normalizeDate(prepared.date),
        timeZone: prepared.timeZone || googleCalendarService.getOAuthConfig().defaultTimeZone || 'UTC',
        meetingLink: PLACEHOLDER_LINK_RE.test(String(prepared.meetingLink || '')) ? null : prepared.meetingLink
      };

      const { activeParticipantIds, attendees } = await meetingService.resolveParticipantAttendees(
        prepared.participants || []
      );

      try {
        const { meetWarning, ...syncFields } = await withRetry(
          () => googleCalendarService.createOrSyncEvent(ownerId, meetingForSync, attendees),
          { maxAttempts: maxRetries, baseDelayMs: retryDelayMs }
        );

        let finalFields = {
          ...syncFields,
          participants: activeParticipantIds,
          generateMeet: true,
          syncWithGoogle: true,
          googleOwnerUserId: ownerId
        };

        if (finalFields.meetStatus === 'pending' && !finalFields.meetingLink && finalFields.googleEventId) {
          const polled = await this.pollPendingConference(
            ownerId,
            { ...meetingForSync, googleEventId: finalFields.googleEventId, googleCalendarId: finalFields.googleCalendarId },
            { attempts: pendingPollAttempts, delayMs: pendingPollDelayMs }
          );
          if (polled.meetUrl) {
            finalFields = {
              ...finalFields,
              meetingLink: polled.meetUrl,
              meetStatus: 'ready',
              googleConferenceId: polled.googleConferenceId || finalFields.googleConferenceId || null,
              lastSyncedAt: new Date().toISOString()
            };
          } else if (polled.meetStatus === 'failed') {
            finalFields.meetStatus = 'failed';
          }
        }

        const updatedRecord = await dbService.update(COLLECTION, meeting.id, finalFields);

        if (googleCalendarService.isGoogleMeetUrl(updatedRecord.meetingLink)) {
          if (seenMeetUrls.has(updatedRecord.meetingLink) && updatedRecord.meetingLink !== meeting.meetingLink) {
            throw new Error(`Duplicate Google Meet URL detected: ${updatedRecord.meetingLink}`);
          }
          seenMeetUrls.add(updatedRecord.meetingLink);
          summary.updated += 1;

          await auditService.log({
            action: 'MEETING_MEET_BACKFILLED',
            performedBy: ownerId,
            targetResource: 'meetings',
            targetId: meeting.id,
            details: {
              title: updatedRecord.title,
              googleEventId: updatedRecord.googleEventId,
              meetingLink: updatedRecord.meetingLink,
              usedFallbackOwner: ownerResolution.usedFallback
            }
          });

          logger.log(
            `[Backfill][OK] Meeting #${meeting.id} ("${meeting.title}") -> ${updatedRecord.meetingLink} (event=${updatedRecord.googleEventId}, owner=${ownerId})`
          );
          summary.results.push({
            id: meeting.id,
            title: meeting.title,
            date: meetingForSync.date,
            status: updatedRecord.status,
            outcome: 'updated',
            meetingLink: updatedRecord.meetingLink,
            googleEventId: updatedRecord.googleEventId,
            googleConferenceId: updatedRecord.googleConferenceId,
            calendarOwnerUserId: ownerId,
            usedFallbackOwner: ownerResolution.usedFallback
          });
        } else if (updatedRecord.meetStatus === 'pending') {
          summary.pending += 1;
          logger.warn(
            `[Backfill][PENDING] Meeting #${meeting.id} ("${meeting.title}"): ${meetWarning || 'Conference still provisioning'}`
          );
          summary.results.push({
            id: meeting.id,
            title: meeting.title,
            date: meetingForSync.date,
            status: updatedRecord.status,
            outcome: 'pending',
            googleEventId: updatedRecord.googleEventId,
            calendarOwnerUserId: ownerId,
            reason: meetWarning || 'Google Meet conference provisioning is pending'
          });
        } else {
          summary.failed += 1;
          const reason = meetWarning || 'Google Calendar did not return a Meet URL';
          await dbService.update(COLLECTION, meeting.id, {
            meetStatus: 'failed',
            syncError: updatedRecord.syncError || reason
          });
          logger.error(`[Backfill][FAIL] Meeting #${meeting.id} ("${meeting.title}"): ${reason}`);
          summary.results.push({
            id: meeting.id,
            title: meeting.title,
            date: meetingForSync.date,
            status: meeting.status,
            outcome: 'failed',
            googleEventId: updatedRecord.googleEventId || null,
            error: reason
          });
        }
      } catch (error) {
        summary.failed += 1;
        await dbService.update(COLLECTION, meeting.id, {
          syncStatus: 'FAILED',
          meetStatus: 'failed',
          syncError: error.message || 'Google Calendar backfill failed.'
        });
        logger.error(`[Backfill][ERROR] Meeting #${meeting.id} ("${meeting.title}"): ${error.message}`);
        summary.results.push({
          id: meeting.id,
          title: meeting.title,
          date: meetingForSync.date,
          status: meeting.status,
          outcome: 'failed',
          error: error.message
        });
      }
    }

    summary.uniqueMeetUrls = Array.from(seenMeetUrls);
    return summary;
  }
}

module.exports = new MeetBackfillService();
