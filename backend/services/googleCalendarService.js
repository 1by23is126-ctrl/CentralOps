const fs = require('fs').promises;
const path = require('path');
const jwt = require('jsonwebtoken');
const { google } = require('googleapis');
const { getAccessTokenSecret } = require('../utils/jwtConfig');

const GOOGLE_SCOPES = ['https://www.googleapis.com/auth/calendar.events'];
const TOKEN_STORE_PATH = path.join(__dirname, '../config/googleOAuthStore.json');

class GoogleCalendarService {
  constructor() {
    this.storeLock = Promise.resolve();
  }

  getOAuthConfig() {
    const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const redirectUri = (
      process.env.GOOGLE_REDIRECT_URI ||
      `http://localhost:${process.env.PORT || 5000}/api/meetings/google/oauth/callback`
    ).trim();
    const calendarId = (process.env.GOOGLE_CALENDAR_ID || 'primary').trim();
    const defaultTimeZone = (process.env.DEFAULT_TIMEZONE || 'UTC').trim();

    const missingEnvVars = [];
    if (!clientId) missingEnvVars.push('GOOGLE_CLIENT_ID');
    if (!clientSecret) missingEnvVars.push('GOOGLE_CLIENT_SECRET');
    if (!redirectUri) missingEnvVars.push('GOOGLE_REDIRECT_URI');

    return {
      clientId,
      clientSecret,
      redirectUri,
      calendarId,
      defaultTimeZone,
      configured: missingEnvVars.length === 0,
      missingEnvVars,
      scopes: GOOGLE_SCOPES
    };
  }

  createOAuthClient() {
    const config = this.getOAuthConfig();
    if (!config.configured) {
      const err = new Error(
        `Google Calendar OAuth is not configured. Missing: ${config.missingEnvVars.join(', ')}`
      );
      err.statusCode = 503;
      err.code = 'GOOGLE_OAUTH_NOT_CONFIGURED';
      throw err;
    }
    return new google.auth.OAuth2(config.clientId, config.clientSecret, config.redirectUri);
  }

  withStoreLock(fn) {
    const next = this.storeLock.catch(() => {}).then(fn);
    this.storeLock = next;
    return next;
  }

  async readAllUserTokens() {
    try {
      const raw = await fs.readFile(TOKEN_STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.users === 'object' && parsed.users !== null) {
        return parsed.users;
      }
      return {};
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  async getUserTokenRecord(userId) {
    if (!userId) return null;
    const users = await this.readAllUserTokens();
    return users[String(userId)] || null;
  }

  async saveUserTokenRecord(userId, tokenRecord) {
    return this.withStoreLock(async () => {
      const users = await this.readAllUserTokens();
      users[String(userId)] = tokenRecord;
      await fs.mkdir(path.dirname(TOKEN_STORE_PATH), { recursive: true });
      await fs.writeFile(TOKEN_STORE_PATH, JSON.stringify({ users }, null, 2), 'utf8');
      return tokenRecord;
    });
  }

  async clearUserTokenRecord(userId) {
    if (!userId) return;
    return this.withStoreLock(async () => {
      const users = await this.readAllUserTokens();
      if (users[String(userId)]) {
        delete users[String(userId)];
        await fs.mkdir(path.dirname(TOKEN_STORE_PATH), { recursive: true });
        await fs.writeFile(TOKEN_STORE_PATH, JSON.stringify({ users }, null, 2), 'utf8');
      }
    });
  }

  async getConnectionStatus(userId, options = {}) {
    const config = this.getOAuthConfig();
    const record = await this.getUserTokenRecord(userId);
    const hasRefreshToken = Boolean(record?.refresh_token);
    const hasValidAccessToken = Boolean(
      record?.access_token && record?.expiry_date && Number(record.expiry_date) > Date.now() + 60000
    );

    if (record && !hasRefreshToken && !hasValidAccessToken) {
      await this.clearUserTokenRecord(userId);
    }

    let connected = config.configured && (hasRefreshToken || hasValidAccessToken);
    let verificationError = null;

    if (connected && options.verify) {
      try {
        await this.verifyCalendarAccess(userId);
      } catch (err) {
        if (this.isRevokedOrInvalidGrant(err) || err?.statusCode === 401) {
          connected = false;
          verificationError = err.message;
        }
      }
    }

    return {
      configured: config.configured,
      connected,
      connectedUserId: String(userId),
      calendarId: config.calendarId,
      defaultTimeZone: config.defaultTimeZone,
      redirectUri: config.redirectUri,
      scopes: config.scopes,
      missingEnvVars: config.missingEnvVars,
      connectedAt: connected ? record?.connectedAt || null : null,
      ...(verificationError ? { verificationError } : {})
    };
  }

  createAuthUrl(userId) {
    const oauth2Client = this.createOAuthClient();
    const state = jwt.sign(
      { userId: String(userId), purpose: 'google-calendar-oauth' },
      getAccessTokenSecret(),
      { expiresIn: '10m' }
    );

    return oauth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: true,
      scope: GOOGLE_SCOPES,
      state
    });
  }

  verifyOAuthState(stateToken) {
    try {
      const decoded = jwt.verify(stateToken, getAccessTokenSecret());
      if (decoded.purpose !== 'google-calendar-oauth' || !decoded.userId) {
        throw new Error('Invalid OAuth state');
      }
      return decoded;
    } catch {
      const err = new Error('Invalid or expired Google OAuth state token');
      err.statusCode = 400;
      throw err;
    }
  }

  async exchangeCodeForTokens(code, stateToken) {
    const decoded = this.verifyOAuthState(stateToken);
    const userId = String(decoded.userId);
    const oauth2Client = this.createOAuthClient();

    try {
      const { tokens } = await oauth2Client.getToken(code);
      if (!tokens || !tokens.access_token) {
        const err = new Error('Google OAuth did not return an access token');
        err.statusCode = 502;
        throw err;
      }

      const existing = await this.getUserTokenRecord(userId);
      const record = {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token || existing?.refresh_token || null,
        token_type: tokens.token_type || 'Bearer',
        scope: tokens.scope || GOOGLE_SCOPES.join(' '),
        expiry_date: tokens.expiry_date || Date.now() + 3600 * 1000,
        connectedAt: new Date().toISOString()
      };

      await this.saveUserTokenRecord(userId, record);
      return {
        userId,
        connected: true,
        connectedAt: record.connectedAt
      };
    } catch (error) {
      const safeMsg = this.extractGoogleErrorMessage(error, 'Failed to exchange Google OAuth code');
      const err = new Error(safeMsg);
      err.statusCode = error.statusCode || 502;
      throw err;
    }
  }

  async getAuthorizedCalendarClient(userId) {
    const oauth2Client = this.createOAuthClient();
    const record = await this.getUserTokenRecord(userId);

    if (!record || (!record.access_token && !record.refresh_token)) {
      const err = new Error('Google Calendar is not connected for this user account.');
      err.statusCode = 401;
      err.code = 'GOOGLE_OAUTH_NOT_CONNECTED';
      throw err;
    }

    oauth2Client.setCredentials({
      access_token: record.access_token,
      refresh_token: record.refresh_token,
      token_type: record.token_type,
      scope: record.scope,
      expiry_date: record.expiry_date
    });

    // Persist refreshed tokens securely without logging sensitive values
    oauth2Client.on('tokens', (newTokens) => {
      if (!newTokens) return;
      this.saveUserTokenRecord(userId, {
        ...record,
        access_token: newTokens.access_token || record.access_token,
        refresh_token: newTokens.refresh_token || record.refresh_token,
        expiry_date: newTokens.expiry_date || record.expiry_date,
        scope: newTokens.scope || record.scope
      }).catch(() => {});
    });

    // Proactively refresh if expired or missing access_token
    const expiryMs = record.expiry_date ? Number(record.expiry_date) : 0;
    const isExpired = !record.access_token || !expiryMs || Date.now() >= expiryMs - 60000;
    if (isExpired) {
      if (!record.refresh_token) {
        await this.clearUserTokenRecord(userId);
        const err = new Error('Google Calendar access token expired and no refresh token is available. Please reconnect Google Calendar.');
        err.statusCode = 401;
        err.code = 'GOOGLE_OAUTH_EXPIRED';
        throw err;
      }
      try {
        const refreshed = await oauth2Client.refreshAccessToken();
        const credentials = refreshed?.credentials;
        if (credentials?.access_token) {
          await this.saveUserTokenRecord(userId, {
            ...record,
            access_token: credentials.access_token,
            refresh_token: credentials.refresh_token || record.refresh_token,
            expiry_date: credentials.expiry_date || Date.now() + 3600 * 1000
          });
          oauth2Client.setCredentials({
            ...credentials,
            refresh_token: credentials.refresh_token || record.refresh_token
          });
        }
      } catch (refreshError) {
        if (this.isRevokedOrInvalidGrant(refreshError)) {
          await this.clearUserTokenRecord(userId);
          const err = new Error('Google Calendar permissions were revoked or expired. Please reconnect your Google account.');
          err.statusCode = 401;
          err.code = 'GOOGLE_OAUTH_REVOKED';
          throw err;
        }
        throw refreshError;
      }
    }

    return google.calendar({ version: 'v3', auth: oauth2Client });
  }

  async verifyCalendarAccess(userId) {
    const calendar = await this.getAuthorizedCalendarClient(userId);
    const calendarId = this.getOAuthConfig().calendarId || 'primary';
    try {
      const res = await calendar.calendars.get({ calendarId });
      return { verified: true, calendarId: res?.data?.id || calendarId };
    } catch (error) {
      if (this.isRevokedOrInvalidGrant(error)) {
        await this.clearUserTokenRecord(userId);
        const err = new Error('Google Calendar permissions were revoked or expired. Please reconnect your Google account.');
        err.statusCode = 401;
        err.code = 'GOOGLE_OAUTH_REVOKED';
        throw err;
      }
      throw error;
    }
  }

  isRevokedOrInvalidGrant(error) {
    const raw = `${error?.message || ''} ${error?.response?.data?.error || ''} ${error?.response?.data?.error_description || ''}`.toLowerCase();
    return (
      raw.includes('invalid_grant') ||
      raw.includes('revoked') ||
      raw.includes('invalid_credentials') ||
      error?.code === 401 ||
      error?.status === 401 ||
      error?.response?.status === 401
    );
  }

  extractGoogleErrorMessage(error, fallback = 'Google Calendar API request failed') {
    const apiMsg =
      error?.response?.data?.error?.message ||
      error?.response?.data?.error_description ||
      error?.errors?.[0]?.message ||
      error?.message;
    return apiMsg || fallback;
  }

  validateTimeZone(timeZone) {
    const candidate = String(timeZone || this.getOAuthConfig().defaultTimeZone || 'UTC').trim();
    try {
      Intl.DateTimeFormat(undefined, { timeZone: candidate });
      return candidate;
    } catch {
      const err = new Error(`Invalid IANA time zone: "${candidate}"`);
      err.statusCode = 400;
      throw err;
    }
  }

  normalizeDateString(dateValue) {
    if (!dateValue) return '';
    if (dateValue instanceof Date) {
      return dateValue.toISOString().split('T')[0];
    }
    const str = String(dateValue).trim();
    return str.includes('T') ? str.split('T')[0] : str;
  }

  formatLocalDateTime(dateStr, timeStr) {
    const normalizedDate = this.normalizeDateString(dateStr);
    const [rawH = '00', rawM = '00'] = String(timeStr || '00:00').split(':');
    const hh = rawH.padStart(2, '0');
    const mm = rawM.padStart(2, '0');
    return `${normalizedDate}T${hh}:${mm}:00`;
  }

  isGoogleMeetUrl(url) {
    return /^https:\/\/meet\.google\.com\/[a-z0-9-]+/i.test(String(url || '').trim());
  }

  extractMeetDetails(eventData) {
    const entryPoints = Array.isArray(eventData?.conferenceData?.entryPoints)
      ? eventData.conferenceData.entryPoints
      : [];
    const videoEntry = entryPoints.find(
      (ep) => ep?.entryPointType === 'video' && typeof ep?.uri === 'string' && ep.uri.trim().startsWith('https://')
    );
    const hangoutUri =
      typeof eventData?.hangoutLink === 'string' && eventData.hangoutLink.trim().startsWith('https://')
        ? eventData.hangoutLink.trim()
        : null;
    const meetUrl = videoEntry?.uri?.trim() || hangoutUri || null;
    const statusCode = eventData?.conferenceData?.createRequest?.status?.statusCode || null;
    const googleConferenceId = eventData?.conferenceData?.conferenceId || null;

    let meetStatus = 'none';
    if (meetUrl) {
      meetStatus = 'ready';
    } else if (statusCode === 'pending') {
      meetStatus = 'pending';
    } else if (statusCode === 'failure') {
      meetStatus = 'failure';
    }

    return {
      meetUrl,
      meetStatus: meetStatus === 'failure' ? 'failed' : meetStatus,
      googleConferenceId
    };
  }

  buildEventRequestBody(meeting, attendees = [], { includeConferenceRequest = false } = {}) {
    const timeZone = this.validateTimeZone(meeting.timeZone);
    const body = {
      summary: meeting.title,
      description: meeting.description || '',
      location: meeting.location || 'Virtual',
      start: {
        dateTime: this.formatLocalDateTime(meeting.date, meeting.startTime),
        timeZone
      },
      end: {
        dateTime: this.formatLocalDateTime(meeting.date, meeting.endTime),
        timeZone
      },
      attendees: attendees.map((a) => ({
        email: a.email,
        ...(a.name ? { displayName: a.name } : {})
      })),
      extendedProperties: {
        private: {
          centralOpsMeetingId: String(meeting.id),
          centralOpsSyncId: String(meeting.syncRequestId || '')
        }
      }
    };

    if (includeConferenceRequest && meeting.generateMeet !== false) {
      body.conferenceData = {
        createRequest: {
          requestId: String(
            meeting.conferenceRequestId || meeting.syncRequestId || `centralops-meet-${meeting.id}`
          ),
          conferenceSolutionKey: { type: 'hangoutsMeet' }
        }
      };
    }

    return body;
  }

  async resolvePendingConference(calendar, calendarId, initialEventData) {
    let eventData = initialEventData;
    let meet = this.extractMeetDetails(eventData);

    for (let attempt = 0; attempt < 2 && meet.meetStatus === 'pending' && eventData?.id; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 850));
      const refreshed = await calendar.events.get({
        calendarId,
        eventId: eventData.id,
        conferenceDataVersion: 1
      });
      if (refreshed?.data) {
        eventData = refreshed.data;
        meet = this.extractMeetDetails(eventData);
      }
    }

    return { eventData, meet };
  }

  async getEventConferenceDetails(userId, meeting) {
    if (!meeting?.googleEventId) {
      return { meetUrl: null, meetStatus: 'none', googleConferenceId: null };
    }
    const calendar = await this.getAuthorizedCalendarClient(userId);
    const calendarId = meeting.googleCalendarId || this.getOAuthConfig().calendarId || 'primary';
    const res = await calendar.events.get({
      calendarId,
      eventId: meeting.googleEventId,
      conferenceDataVersion: 1
    });
    return this.extractMeetDetails(res?.data);
  }

  async createOrSyncEvent(userId, meeting, attendees = []) {
    const calendar = await this.getAuthorizedCalendarClient(userId);
    const calendarId = meeting.googleCalendarId || this.getOAuthConfig().calendarId || 'primary';
    const hasCustomLink = Boolean(
      meeting.meetingLink &&
        !/centralops\.com|example\.com/i.test(String(meeting.meetingLink)) &&
        !this.isGoogleMeetUrl(meeting.meetingLink)
    );
    const shouldRequestMeet = meeting.generateMeet !== false && !hasCustomLink && !this.isGoogleMeetUrl(meeting.meetingLink);
    const conferenceRequestId =
      meeting.conferenceRequestId || meeting.syncRequestId || `centralops-meet-${meeting.id}`;

    try {
      let eventData = null;

      if (meeting.googleEventId) {
        try {
          const existingRes = await calendar.events.get({
            calendarId,
            eventId: meeting.googleEventId,
            conferenceDataVersion: 1
          });
          const existingMeet = this.extractMeetDetails(existingRes?.data);
          const needConferenceOnExisting = shouldRequestMeet && !existingMeet.meetUrl && existingMeet.meetStatus !== 'pending';
          const patchBody = this.buildEventRequestBody(
            { ...meeting, conferenceRequestId },
            attendees,
            { includeConferenceRequest: needConferenceOnExisting }
          );
          const res = await calendar.events.patch({
            calendarId,
            eventId: meeting.googleEventId,
            sendUpdates: 'all',
            conferenceDataVersion: 1,
            requestBody: patchBody
          });
          eventData = res.data;
        } catch (patchError) {
          const patchStatus = patchError?.code || patchError?.status || patchError?.response?.status;
          if (patchStatus !== 404 && patchStatus !== 410) {
            throw patchError;
          }
        }
      }

      if (!eventData) {
        // Idempotency lookup by centralOpsSyncId to avoid duplicate events on retry
        if (meeting.syncRequestId) {
          const existingList = await calendar.events.list({
            calendarId,
            privateExtendedProperty: [`centralOpsSyncId=${meeting.syncRequestId}`],
            maxResults: 1,
            singleEvents: false
          });
          if (Array.isArray(existingList?.data?.items) && existingList.data.items.length > 0) {
            const existingEvent = existingList.data.items[0];
            const existingMeet = this.extractMeetDetails(existingEvent);
            const needConferenceOnFound = shouldRequestMeet && !existingMeet.meetUrl && existingMeet.meetStatus !== 'pending';
            const patchBody = this.buildEventRequestBody(
              { ...meeting, conferenceRequestId },
              attendees,
              { includeConferenceRequest: needConferenceOnFound }
            );
            const patched = await calendar.events.patch({
              calendarId,
              eventId: existingEvent.id,
              sendUpdates: 'all',
              conferenceDataVersion: 1,
              requestBody: patchBody
            });
            eventData = patched.data;
          }
        }

        if (!eventData) {
          const insertBody = this.buildEventRequestBody(
            { ...meeting, conferenceRequestId },
            attendees,
            { includeConferenceRequest: shouldRequestMeet }
          );
          const inserted = await calendar.events.insert({
            calendarId,
            sendUpdates: 'all',
            conferenceDataVersion: 1,
            requestBody: insertBody
          });
          eventData = inserted.data;
        }
      }

      const resolved = await this.resolvePendingConference(calendar, calendarId, eventData);
      eventData = resolved.eventData;
      const meet = resolved.meet;

      const resolvedLink = meet.meetUrl || (hasCustomLink ? meeting.meetingLink : null);
      const meetWarning =
        shouldRequestMeet && meet.meetStatus === 'pending'
          ? 'Google Calendar event created, and the Google Meet link is still provisioning. Refresh meeting details shortly.'
          : shouldRequestMeet && meet.meetStatus === 'failed'
            ? 'Google Calendar event created, but Google Meet conference generation failed. Use Retry Sync to request a new Meet link.'
            : null;

      return {
        googleEventId: eventData.id,
        googleCalendarId: calendarId,
        googleCalendarHtmlLink: eventData.htmlLink || null,
        googleOwnerUserId: String(userId),
        googleConferenceId: meet.googleConferenceId,
        conferenceRequestId: shouldRequestMeet ? conferenceRequestId : meeting.conferenceRequestId || null,
        meetingLink: resolvedLink,
        meetStatus: meet.meetStatus !== 'none' ? meet.meetStatus : hasCustomLink ? 'custom' : 'none',
        meetWarning,
        syncStatus: 'SYNCED',
        syncError: null,
        lastSyncedAt: new Date().toISOString()
      };
    } catch (error) {
      if (this.isRevokedOrInvalidGrant(error)) {
        await this.clearUserTokenRecord(userId);
      }
      const err = new Error(this.extractGoogleErrorMessage(error, 'Failed to synchronize Google Calendar event'));
      err.statusCode = error.code || error.response?.status || 502;
      throw err;
    }
  }

  async updateCalendarEvent(userId, meeting, attendees = []) {
    if (!meeting.googleEventId) {
      return this.createOrSyncEvent(userId, meeting, attendees);
    }

    const calendar = await this.getAuthorizedCalendarClient(userId);
    const calendarId = meeting.googleCalendarId || this.getOAuthConfig().calendarId || 'primary';
    const hasCustomLink = Boolean(
      meeting.meetingLink &&
        !/centralops\.com|example\.com/i.test(String(meeting.meetingLink)) &&
        !this.isGoogleMeetUrl(meeting.meetingLink)
    );
    const shouldRequestMeet =
      meeting.generateMeet !== false && !hasCustomLink && !this.isGoogleMeetUrl(meeting.meetingLink);
    const conferenceRequestId =
      meeting.conferenceRequestId || meeting.syncRequestId || `centralops-meet-${meeting.id}`;

    try {
      let existingMeet = { meetUrl: null, meetStatus: 'none', googleConferenceId: null };
      if (shouldRequestMeet) {
        try {
          const current = await calendar.events.get({
            calendarId,
            eventId: meeting.googleEventId,
            conferenceDataVersion: 1
          });
          existingMeet = this.extractMeetDetails(current?.data);
        } catch {
          // Proceed with patch; patch handles 404/error explicitly
        }
      }

      const needConference = shouldRequestMeet && !existingMeet.meetUrl && existingMeet.meetStatus !== 'pending';
      const requestBody = this.buildEventRequestBody(
        { ...meeting, conferenceRequestId },
        attendees,
        { includeConferenceRequest: needConference }
      );

      const res = await calendar.events.patch({
        calendarId,
        eventId: meeting.googleEventId,
        sendUpdates: 'all',
        conferenceDataVersion: 1,
        requestBody
      });

      const resolved = await this.resolvePendingConference(calendar, calendarId, res.data);
      const eventData = resolved.eventData;
      const meet = resolved.meet;
      const resolvedLink = meet.meetUrl || (this.isGoogleMeetUrl(meeting.meetingLink) || hasCustomLink ? meeting.meetingLink : null);

      const meetWarning =
        shouldRequestMeet && meet.meetStatus === 'pending'
          ? 'Google Calendar event updated, and the Google Meet link is still provisioning.'
          : shouldRequestMeet && meet.meetStatus === 'failed'
            ? 'Google Calendar event updated, but Google Meet conference generation failed.'
            : null;

      return {
        googleEventId: eventData.id,
        googleCalendarId: calendarId,
        googleCalendarHtmlLink: eventData.htmlLink || meeting.googleCalendarHtmlLink || null,
        googleConferenceId: meet.googleConferenceId || meeting.googleConferenceId || null,
        conferenceRequestId: shouldRequestMeet ? conferenceRequestId : meeting.conferenceRequestId || null,
        meetingLink: resolvedLink,
        meetStatus: meet.meetStatus !== 'none' ? meet.meetStatus : resolvedLink ? (this.isGoogleMeetUrl(resolvedLink) ? 'ready' : 'custom') : 'none',
        meetWarning,
        syncStatus: 'SYNCED',
        syncError: null,
        lastSyncedAt: new Date().toISOString()
      };
    } catch (error) {
      if (this.isRevokedOrInvalidGrant(error)) {
        await this.clearUserTokenRecord(userId);
      }
      const err = new Error(this.extractGoogleErrorMessage(error, 'Failed to update Google Calendar event'));
      err.statusCode = error.code || error.response?.status || 502;
      throw err;
    }
  }

  async deleteCalendarEvent(userId, meeting) {
    if (!meeting.googleEventId) {
      return { deleted: false };
    }

    const calendar = await this.getAuthorizedCalendarClient(userId);
    const calendarId = meeting.googleCalendarId || this.getOAuthConfig().calendarId || 'primary';

    try {
      await calendar.events.delete({
        calendarId,
        eventId: meeting.googleEventId,
        sendUpdates: 'all'
      });
      return { deleted: true };
    } catch (error) {
      const status = error?.code || error?.status || error?.response?.status;
      if (status === 404 || status === 410) {
        return { deleted: true, alreadyGone: true };
      }
      if (this.isRevokedOrInvalidGrant(error)) {
        await this.clearUserTokenRecord(userId);
      }
      const err = new Error(this.extractGoogleErrorMessage(error, 'Failed to cancel Google Calendar event'));
      err.statusCode = status || 502;
      throw err;
    }
  }
}

module.exports = new GoogleCalendarService();
