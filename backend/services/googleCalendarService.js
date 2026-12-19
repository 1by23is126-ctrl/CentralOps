const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { google } = require('googleapis');
const { getAccessTokenSecret } = require('../utils/jwtConfig');
const { getConfiguredRawKey, parseEncryptionKey, encryptJson, decryptJson } = require('../utils/cryptoUtil');

const CALENDAR_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const CALENDAR_FREEBUSY_SCOPE = 'https://www.googleapis.com/auth/calendar.events.freebusy';
const ACCEPTED_FREEBUSY_SCOPES = new Set([
  CALENDAR_FREEBUSY_SCOPE,
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar'
]);
const GOOGLE_SCOPES = [CALENDAR_EVENTS_SCOPE, CALENDAR_FREEBUSY_SCOPE];
const DEFAULT_TOKEN_STORE_PATH = path.join(__dirname, '../config/googleOAuthStore.json');

class GoogleCalendarService {
  constructor() {
    this.storeLock = Promise.resolve();
  }

  getOAuthConfig() {
    const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const redirectUri = (process.env.GOOGLE_REDIRECT_URI || '').trim();
    const calendarId = (process.env.GOOGLE_CALENDAR_ID || 'primary').trim();
    const defaultTimeZone = (process.env.DEFAULT_TIMEZONE || 'UTC').trim();

    const missingEnvVars = [];
    if (!clientId) missingEnvVars.push('GOOGLE_CLIENT_ID');
    if (!clientSecret) missingEnvVars.push('GOOGLE_CLIENT_SECRET');
    if (!redirectUri) {
      if (process.env.NODE_ENV === 'production') {
        missingEnvVars.push('GOOGLE_REDIRECT_URI');
      } else {
        return {
          clientId,
          clientSecret,
          redirectUri: `http://localhost:${process.env.PORT || 5000}/api/meetings/google/oauth/callback`,
          calendarId,
          defaultTimeZone,
          configured: missingEnvVars.length === 0,
          missingEnvVars,
          scopes: GOOGLE_SCOPES
        };
      }
    }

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

  parseGrantedScopes(scopeValue) {
    if (Array.isArray(scopeValue)) {
      return Array.from(new Set(scopeValue.map((s) => String(s || '').trim()).filter(Boolean)));
    }
    return Array.from(
      new Set(
        String(scopeValue || '')
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
  }

  hasFreeBusyScope(scopeValue) {
    return this.parseGrantedScopes(scopeValue).some((s) => ACCEPTED_FREEBUSY_SCOPES.has(s));
  }

  hasCalendarEventsScope(scopeValue) {
    const granted = this.parseGrantedScopes(scopeValue);
    if (granted.length === 0) return true;
    return granted.includes(CALENDAR_EVENTS_SCOPE) || granted.includes('https://www.googleapis.com/auth/calendar');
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

  getTokenStorePath() {
    return process.env.GOOGLE_OAUTH_STORE_PATH
      ? path.resolve(process.env.GOOGLE_OAUTH_STORE_PATH)
      : DEFAULT_TOKEN_STORE_PATH;
  }

  withStoreLock(fn) {
    const next = this.storeLock.catch(() => {}).then(fn);
    this.storeLock = next;
    return next;
  }

  async _readRawStoreMap() {
    try {
      const raw = await fs.readFile(this.getTokenStorePath(), 'utf8');
      if (!raw.trim()) return {};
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

  async _writeRawStoreAtomic(usersMap) {
    const storePath = this.getTokenStorePath();
    await fs.mkdir(path.dirname(storePath), { recursive: true });
    const tempPath = `${storePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const serialized = JSON.stringify({ users: usersMap }, null, 2);
    try {
      await fs.writeFile(tempPath, serialized, 'utf8');
      await fs.rename(tempPath, storePath);
    } catch (err) {
      await fs.unlink(tempPath).catch(() => {});
      throw err;
    }
  }

  _decodeRawRecord(rawRecord) {
    if (!rawRecord || typeof rawRecord !== 'object') return null;
    if (rawRecord.encrypted) {
      const decrypted = decryptJson(rawRecord.encrypted);
      return { ...decrypted, _encryptedAtRest: true };
    }
    return { ...rawRecord, _legacyPlaintext: true };
  }

  async readAllUserTokens() {
    const rawMap = await this._readRawStoreMap();
    const decoded = {};
    for (const [uid, entry] of Object.entries(rawMap)) {
      decoded[uid] = this._decodeRawRecord(entry);
    }
    return decoded;
  }

  async getUserTokenRecord(userId) {
    if (!userId) return null;
    const rawMap = await this._readRawStoreMap();
    const rawEntry = rawMap[String(userId)] || null;
    if (!rawEntry) return null;
    const decoded = this._decodeRawRecord(rawEntry);
    // Transparently upgrade legacy plaintext entries when an encryption key is configured
    if (decoded && decoded._legacyPlaintext && getConfiguredRawKey()) {
      try {
        const { _legacyPlaintext, ...cleanToken } = decoded;
        await this.saveUserTokenRecord(userId, cleanToken);
        return { ...cleanToken, _encryptedAtRest: true };
      } catch (_err) {
        // Keep returning decoded legacy record if migration fails safely
      }
    }
    return decoded;
  }

  async saveUserTokenRecord(userId, tokenRecord) {
    // Reject missing or malformed key BEFORE mutating store so tokens are never written in plaintext
    parseEncryptionKey(getConfiguredRawKey());
    const { _legacyPlaintext, _encryptedAtRest, ...cleanPayload } = tokenRecord || {};
    const encryptedEnvelope = encryptJson(cleanPayload);

    return this.withStoreLock(async () => {
      const rawMap = await this._readRawStoreMap();
      rawMap[String(userId)] = {
        encrypted: encryptedEnvelope,
        updatedAt: new Date().toISOString()
      };
      await this._writeRawStoreAtomic(rawMap);
      return cleanPayload;
    });
  }

  async migratePlaintextTokens() {
    parseEncryptionKey(getConfiguredRawKey());
    return this.withStoreLock(async () => {
      const rawMap = await this._readRawStoreMap();
      let migrated = 0;
      let alreadyEncrypted = 0;
      const nextMap = { ...rawMap };

      for (const [uid, entry] of Object.entries(rawMap)) {
        if (entry && entry.encrypted) {
          alreadyEncrypted += 1;
          continue;
        }
        if (entry && (entry.access_token || entry.refresh_token)) {
          const { _legacyPlaintext, _encryptedAtRest, ...cleanPayload } = entry;
          nextMap[uid] = {
            encrypted: encryptJson(cleanPayload),
            updatedAt: new Date().toISOString()
          };
          migrated += 1;
        }
      }

      if (migrated > 0) {
        await this._writeRawStoreAtomic(nextMap);
      }
      return { migrated, alreadyEncrypted, total: migrated + alreadyEncrypted };
    });
  }

  async clearUserTokenRecord(userId) {
    if (!userId) return;
    return this.withStoreLock(async () => {
      const rawMap = await this._readRawStoreMap();
      if (rawMap[String(userId)]) {
        delete rawMap[String(userId)];
        await this._writeRawStoreAtomic(rawMap);
      }
    });
  }

  async getConnectionStatus(userId, options = {}) {
    const config = this.getOAuthConfig();
    let record = null;
    let decryptionFailed = false;
    let decryptionError = null;

    try {
      record = await this.getUserTokenRecord(userId);
    } catch (err) {
      decryptionFailed = true;
      decryptionError = err.message;
    }

    const hasRefreshToken = Boolean(record?.refresh_token);
    const hasValidAccessToken = Boolean(
      record?.access_token && record?.expiry_date && Number(record.expiry_date) > Date.now() + 60000
    );

    if (record && !hasRefreshToken && !hasValidAccessToken) {
      await this.clearUserTokenRecord(userId);
    }

    let connected = !decryptionFailed && config.configured && (hasRefreshToken || hasValidAccessToken);
    let verificationError = decryptionError;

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

    const grantedScopes = connected ? this.parseGrantedScopes(record?.scope) : [];
    const freeBusyAuthorized = connected && this.hasFreeBusyScope(record?.scope);
    const calendarEventsAuthorized = connected && this.hasCalendarEventsScope(record?.scope);
    const missingScopes = connected
      ? GOOGLE_SCOPES.filter((s) => (s === CALENDAR_FREEBUSY_SCOPE ? !freeBusyAuthorized : !calendarEventsAuthorized))
      : [...GOOGLE_SCOPES];
    const needsReauthorization = decryptionFailed || (connected && missingScopes.length > 0);

    return {
      configured: config.configured,
      connected,
      connectedUserId: String(userId),
      calendarId: config.calendarId,
      defaultTimeZone: config.defaultTimeZone,
      redirectUri: config.redirectUri,
      scopes: config.scopes,
      grantedScopes,
      missingScopes,
      calendarEventsAuthorized,
      freeBusyAuthorized,
      needsReauthorization,
      encryptedAtRest: Boolean(record?._encryptedAtRest),
      needsEncryptionMigration: Boolean(record?._legacyPlaintext),
      ...(decryptionFailed ? { decryptionFailed: true, keyRecoveryRequired: true } : {}),
      missingEnvVars: config.missingEnvVars,
      connectedAt: connected ? record?.connectedAt || null : null,
      ...(verificationError ? { verificationError } : {})
    };
  }

  createAuthUrl(userId, { loginHint = null } = {}) {
    if (process.env.NODE_ENV === 'production' || getConfiguredRawKey()) {
      parseEncryptionKey(getConfiguredRawKey());
    }
    const oauth2Client = this.createOAuthClient();
    const state = jwt.sign(
      {
        userId: String(userId),
        purpose: 'google-calendar-oauth',
        nonce: crypto.randomBytes(24).toString('base64url'),
        redirectUri: this.getOAuthConfig().redirectUri
      },
      getAccessTokenSecret(),
      { expiresIn: '10m', issuer: 'centralops', audience: 'google-oauth-callback' }
    );

    const authOptions = {
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: true,
      scope: GOOGLE_SCOPES,
      state
    };
    if (loginHint && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(loginHint).trim())) {
      authOptions.login_hint = String(loginHint).trim();
    }

    return oauth2Client.generateAuthUrl(authOptions);
  }

  classifyOAuthError(oauthError, errorDescription = '') {
    const code = String(oauthError || 'oauth_error').trim();
    const desc = String(errorDescription || '').trim();
    const combined = `${code} ${desc}`.toLowerCase();

    if (code === 'access_denied' || /\baccess_denied\b/.test(combined)) {
      return {
        code: 'access_denied',
        message:
          desc ||
          'Google denied Calendar access (access_denied). Ensure your Google account is added to OAuth Consent Screen -> Test Users in Google Cloud Console (if the app is in Testing mode), confirm you clicked Allow on all Calendar permissions, and verify no Workspace admin policy blocks unverified apps.'
      };
    }
    if (code === 'redirect_uri_mismatch' || /redirect_uri_mismatch/.test(combined)) {
      return {
        code: 'redirect_uri_mismatch',
        message: `OAuth redirect URI mismatch. Ensure "${this.getOAuthConfig().redirectUri}" is registered under Authorized redirect URIs in Google Cloud Console.`
      };
    }
    if (code === 'invalid_client' || code === 'unauthorized_client') {
      return {
        code,
        message: 'Invalid Google OAuth client configuration. Verify GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.'
      };
    }
    if (code === 'INVALID_GOOGLE_OAUTH_STATE' || /state/i.test(code)) {
      return {
        code: 'invalid_state',
        message: 'OAuth security state was invalid or expired. Please click Connect Google Calendar again.'
      };
    }
    if (code === 'invalid_grant' || /invalid_grant/.test(combined)) {
      return {
        code: 'invalid_grant',
        message: 'Authorization code expired or was already used. Please retry connecting Google Calendar.'
      };
    }
    if (/enotfound|etimedout|econnreset|network/i.test(combined)) {
      return {
        code: 'network_error',
        message: 'Network error communicating with Google OAuth servers. Please retry.'
      };
    }
    return {
      code,
      message: desc || code || 'Google Calendar authorization failed.'
    };
  }

  verifyOAuthState(stateToken) {
    try {
      const decoded = jwt.verify(stateToken, getAccessTokenSecret(), {
        issuer: 'centralops',
        audience: 'google-oauth-callback'
      });
      if (decoded.purpose !== 'google-calendar-oauth' || !decoded.userId || !decoded.nonce) {
        throw new Error('Invalid OAuth state');
      }
      if (decoded.redirectUri && decoded.redirectUri !== this.getOAuthConfig().redirectUri) {
        throw new Error('OAuth callback URL changed after authorization started');
      }
      return decoded;
    } catch (error) {
      const err = new Error('Invalid or expired Google OAuth state token');
      err.statusCode = 400;
      err.code = 'INVALID_GOOGLE_OAUTH_STATE';
      err.cause = error?.message;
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
      const grantedScopeStr =
        typeof tokens.scope === 'string' && tokens.scope.trim()
          ? tokens.scope.trim()
          : existing?.scope || '';
      const record = {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token || existing?.refresh_token || null,
        token_type: tokens.token_type || 'Bearer',
        scope: grantedScopeStr,
        expiry_date: tokens.expiry_date || Date.now() + 3600 * 1000,
        connectedAt: new Date().toISOString()
      };

      await this.saveUserTokenRecord(userId, record);
      const grantedScopes = this.parseGrantedScopes(grantedScopeStr);
      const freeBusyAuthorized = this.hasFreeBusyScope(grantedScopeStr);
      const calendarEventsAuthorized = this.hasCalendarEventsScope(grantedScopeStr);
      const missingScopes = GOOGLE_SCOPES.filter((s) =>
        s === CALENDAR_FREEBUSY_SCOPE ? !freeBusyAuthorized : !calendarEventsAuthorized
      );
      return {
        userId,
        connected: true,
        connectedAt: record.connectedAt,
        grantedScopes,
        missingScopes,
        freeBusyAuthorized,
        needsReauthorization: missingScopes.length > 0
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

  getTimeZoneOffsetMs(dateUtc, timeZone) {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    const parts = Object.fromEntries(dtf.formatToParts(dateUtc).map((p) => [p.type, p.value]));
    const hh = parts.hour === '24' ? '00' : parts.hour;
    const asUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(hh),
      Number(parts.minute),
      Number(parts.second)
    );
    return asUtc - dateUtc.getTime();
  }

  localDateTimeToIso(dateStr, timeStr, timeZone = null) {
    const tz = this.validateTimeZone(timeZone);
    const localIso = this.formatLocalDateTime(dateStr, timeStr);
    const [datePart, timePart] = localIso.split('T');
    const [y, m, d] = datePart.split('-').map(Number);
    const [hh, mm, ss] = timePart.split(':').map(Number);
    const guessUtc = new Date(Date.UTC(y, m - 1, d, hh, mm, ss || 0));
    const offset1 = this.getTimeZoneOffsetMs(guessUtc, tz);
    const candidate1 = new Date(guessUtc.getTime() - offset1);
    const offset2 = this.getTimeZoneOffsetMs(candidate1, tz);
    const finalDate = offset1 === offset2 ? candidate1 : new Date(guessUtc.getTime() - offset2);
    return finalDate.toISOString();
  }

  formatIsoToHHMM(isoString, timeZone = null) {
    const dt = new Date(isoString);
    if (Number.isNaN(dt.getTime())) return String(isoString || '').slice(11, 16);
    const tz = this.validateTimeZone(timeZone);
    const dtf = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit'
    });
    return dtf.format(dt);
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

    if (Array.isArray(meeting.reminders) && meeting.reminders.length > 0) {
      const validMinutes = Array.from(
        new Set(
          meeting.reminders
            .map((m) => Number(m))
            .filter((m) => Number.isFinite(m) && m >= 0 && m <= 40320)
        )
      ).slice(0, 5);
      if (validMinutes.length > 0) {
        body.reminders = {
          useDefault: false,
          overrides: validMinutes.map((minutes) => ({ method: 'popup', minutes }))
        };
      }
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
      const status = error?.code || error?.status || error?.response?.status;
      if (status === 404 || status === 410) {
        return this.createOrSyncEvent(userId, meeting, attendees);
      }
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

  isInsufficientScopeError(error) {
    const status = Number(error?.code || error?.status || error?.response?.status || 0);
    const raw = `${error?.message || ''} ${error?.response?.data?.error?.message || ''} ${error?.errors?.[0]?.reason || ''}`.toLowerCase();
    return (
      status === 403 &&
      (raw.includes('insufficient') ||
        raw.includes('permission') ||
        raw.includes('scope') ||
        raw.includes('insufficientpermissions'))
    );
  }

  /**
   * Queries Google Calendar FreeBusy API for the acting user and requested attendee emails.
   * Requires least-privilege FreeBusy scope (`calendar.events.freebusy` or broader read scope).
   */
  async queryFreeBusy(userId, { timeMin, timeMax, emails = [], timeZone = null } = {}) {
    const tz = this.validateTimeZone(timeZone);
    const status = await this.getConnectionStatus(userId);
    if (!status.connected) {
      return {
        connected: false,
        queried: false,
        freeBusyAuthorized: false,
        needsReauthorization: false,
        status: 'disconnected',
        missingScopes: [...GOOGLE_SCOPES],
        timeZone: tz,
        calendars: {},
        calendarErrors: {},
        reason: status.configured
          ? 'Google Calendar is not connected for this user account.'
          : `Google Calendar OAuth is not configured (${status.missingEnvVars.join(', ')}).`
      };
    }

    const freeBusyAuthorized =
      typeof status.freeBusyAuthorized === 'boolean'
        ? status.freeBusyAuthorized
        : this.hasFreeBusyScope(status.grantedScopes || status.scopes);

    if (!freeBusyAuthorized) {
      return {
        connected: true,
        queried: false,
        freeBusyAuthorized: false,
        needsReauthorization: true,
        status: 'reauthorization_required',
        missingScopes: [CALENDAR_FREEBUSY_SCOPE],
        grantedScopes: status.grantedScopes || this.parseGrantedScopes(status.scopes),
        timeZone: tz,
        calendars: {},
        calendarErrors: {},
        reason:
          'Google Calendar is connected without FreeBusy permission (missing https://www.googleapis.com/auth/calendar.events.freebusy). Existing users must re-authorize to verify participant availability.'
      };
    }

    const calendarId = status.calendarId || 'primary';
    const uniqueEmails = Array.from(
      new Set(
        (emails || [])
          .map((e) => String(e || '').trim().toLowerCase())
          .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
      )
    );
    const itemIds = Array.from(new Set([calendarId, ...uniqueEmails]));

    const calendar = await this.getAuthorizedCalendarClient(userId);
    try {
      const res = await calendar.freebusy.query({
        requestBody: {
          timeMin,
          timeMax,
          timeZone: tz,
          items: itemIds.map((id) => ({ id }))
        }
      });

      const rawCalendars = res?.data?.calendars || {};
      const calendars = {};
      const calendarErrors = {};

      for (const id of itemIds) {
        const key = Object.keys(rawCalendars).find((k) => k.toLowerCase() === id.toLowerCase()) || id;
        const entry = rawCalendars[key] || {};
        calendars[id] = Array.isArray(entry.busy)
          ? entry.busy
              .filter((b) => b && b.start && b.end)
              .map((b) => ({ start: b.start, end: b.end }))
          : [];
        if (Array.isArray(entry.errors) && entry.errors.length > 0) {
          calendarErrors[id] = entry.errors.map((e) => `${e.domain || 'calendar'}:${e.reason || 'error'}`);
        }
      }

      return {
        connected: true,
        queried: true,
        freeBusyAuthorized: true,
        needsReauthorization: false,
        status: 'queried',
        calendarId,
        timeZone: tz,
        calendars,
        calendarErrors
      };
    } catch (error) {
      if (this.isRevokedOrInvalidGrant(error)) {
        await this.clearUserTokenRecord(userId);
        return {
          connected: false,
          queried: false,
          freeBusyAuthorized: false,
          needsReauthorization: true,
          status: 'revoked',
          missingScopes: [...GOOGLE_SCOPES],
          timeZone: tz,
          calendars: {},
          calendarErrors: {},
          reason: 'Google Calendar authorization expired or was revoked. Please reconnect Google Calendar.'
        };
      }
      if (this.isInsufficientScopeError(error)) {
        return {
          connected: true,
          queried: false,
          freeBusyAuthorized: false,
          needsReauthorization: true,
          status: 'insufficient_permissions',
          missingScopes: [CALENDAR_FREEBUSY_SCOPE],
          timeZone: tz,
          calendars: {},
          calendarErrors: {},
          reason:
            'Google Calendar denied FreeBusy access due to insufficient permissions (403). Please re-authorize to grant calendar.events.freebusy.'
        };
      }
      const err = new Error(this.extractGoogleErrorMessage(error, 'Failed to query Google Calendar FreeBusy'));
      err.statusCode = error?.code || error?.status || error?.response?.status || 502;
      throw err;
    }
  }

  async withRetry(fn, { maxAttempts = 3, baseDelayMs = 200 } = {}) {
    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await fn();
      } catch (err) {
        lastError = err;
        const status = Number(err?.code || err?.status || err?.response?.status || 0);
        const retryable = status === 429 || (status >= 500 && status <= 599) || /ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(String(err?.code || err?.message || ''));
        if (!retryable || attempt >= maxAttempts) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, attempt - 1)));
      }
    }
    throw lastError;
  }

  /**
   * Reads incremental changes (or initial window) from the user's connected Google Calendar.
   * Automatically recovers from HTTP 410 Gone (expired syncToken) by performing a fresh sync.
   */
  async listCalendarChanges(userId, { syncToken = null, timeMin = null, maxResults = 100 } = {}) {
    const status = await this.getConnectionStatus(userId);
    if (!status.connected) {
      const err = new Error(status.configured ? 'Google Calendar is not connected for this account.' : 'Google Calendar OAuth is not configured.');
      err.statusCode = 400;
      throw err;
    }

    const calendar = await this.getAuthorizedCalendarClient(userId);
    const calendarId = status.calendarId || 'primary';
    const tokenRecord = await this.getUserTokenRecord(userId);
    let activeSyncToken = syncToken || tokenRecord?.syncToken || null;
    let fullSyncPerformed = !activeSyncToken;

    const fetchAllPages = async (useSyncToken) => {
      const items = [];
      let pageToken = null;
      let nextSyncToken = null;
      do {
        const params = {
          calendarId,
          maxResults,
          singleEvents: false,
          showDeleted: true,
          ...(pageToken ? { pageToken } : {}),
          ...(useSyncToken
            ? { syncToken: useSyncToken }
            : { timeMin: timeMin || new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString() })
        };
        const res = await this.withRetry(() => calendar.events.list(params));
        if (Array.isArray(res?.data?.items)) {
          items.push(...res.data.items);
        }
        pageToken = res?.data?.nextPageToken || null;
        if (res?.data?.nextSyncToken) {
          nextSyncToken = res.data.nextSyncToken;
        }
      } while (pageToken);
      return { items, nextSyncToken };
    };

    try {
      const result = await fetchAllPages(activeSyncToken);
      if (result.nextSyncToken && tokenRecord) {
        await this.saveUserTokenRecord(userId, {
          ...tokenRecord,
          syncToken: result.nextSyncToken,
          lastIncrementalSyncAt: new Date().toISOString()
        });
      }
      return { ...result, calendarId, fullSyncPerformed };
    } catch (error) {
      const statusCode = Number(error?.code || error?.status || error?.response?.status || 0);
      if (statusCode === 410 && activeSyncToken) {
        // Expired sync token: clear it and fall back to a clean full sync
        fullSyncPerformed = true;
        const result = await fetchAllPages(null);
        if (result.nextSyncToken && tokenRecord) {
          await this.saveUserTokenRecord(userId, {
            ...tokenRecord,
            syncToken: result.nextSyncToken,
            lastIncrementalSyncAt: new Date().toISOString()
          });
        }
        return { ...result, calendarId, fullSyncPerformed, recoveredFromExpiredSyncToken: true };
      }
      if (this.isRevokedOrInvalidGrant(error)) {
        await this.clearUserTokenRecord(userId);
      }
      const err = new Error(this.extractGoogleErrorMessage(error, 'Failed to list Google Calendar changes'));
      err.statusCode = statusCode || 502;
      throw err;
    }
  }

  /**
   * Registers a Google Calendar push notification webhook channel when a public HTTPS webhook URL is configured.
   */
  async watchCalendarEvents(userId, { webhookUrl = process.env.GOOGLE_WEBHOOK_URL, channelId = null, token = null } = {}) {
    if (!webhookUrl) {
      return { registered: false, reason: 'GOOGLE_WEBHOOK_URL is not configured.' };
    }
    const status = await this.getConnectionStatus(userId);
    if (!status.connected) {
      return { registered: false, reason: 'Google Calendar is not connected.' };
    }
    const calendar = await this.getAuthorizedCalendarClient(userId);
    const calendarId = status.calendarId || 'primary';
    const id = channelId || `centralops-cal-${userId}-${crypto.randomBytes(6).toString('hex')}`;
    const res = await this.withRetry(() =>
      calendar.events.watch({
        calendarId,
        requestBody: {
          id,
          type: 'web_hook',
          address: webhookUrl,
          ...(token ? { token } : {})
        }
      })
    );
    const tokenRecord = await this.getUserTokenRecord(userId);
    if (tokenRecord) {
      await this.saveUserTokenRecord(userId, {
        ...tokenRecord,
        watchChannel: {
          channelId: res.data?.id || id,
          resourceId: res.data?.resourceId || null,
          expiration: res.data?.expiration || null
        }
      });
    }
    return { registered: true, channel: res.data };
  }

  /**
   * Verifies that a CentralOps meeting's linked Google Calendar event actually exists and inspects its Meet link.
   */
  async verifyEventExists(userId, meeting) {
    if (!meeting?.googleEventId) {
      return {
        existsInCentralOps: true,
        existsInGoogleCalendar: false,
        reason: 'Meeting does not have a Google Calendar event ID yet.'
      };
    }
    const status = await this.getConnectionStatus(userId);
    if (!status.connected) {
      return {
        existsInCentralOps: true,
        existsInGoogleCalendar: false,
        reason: 'Google Calendar is not connected for the meeting owner.'
      };
    }
    const calendar = await this.getAuthorizedCalendarClient(userId);
    const calendarId = meeting.googleCalendarId || status.calendarId || 'primary';
    try {
      const res = await this.withRetry(() =>
        calendar.events.get({
          calendarId,
          eventId: meeting.googleEventId,
          conferenceDataVersion: 1
        })
      );
      const ev = res?.data;
      const meet = this.extractMeetDetails(ev);
      return {
        existsInCentralOps: true,
        existsInGoogleCalendar: ev?.status !== 'cancelled',
        googleStatus: ev?.status || 'confirmed',
        googleEventId: ev?.id || meeting.googleEventId,
        htmlLink: ev?.htmlLink || meeting.googleCalendarHtmlLink || null,
        meetUrl: meet.meetUrl || meeting.meetingLink || null,
        meetStatus: meet.meetStatus,
        summary: ev?.summary || meeting.title
      };
    } catch (error) {
      const code = Number(error?.code || error?.status || error?.response?.status || 0);
      if (code === 404 || code === 410) {
        return {
          existsInCentralOps: true,
          existsInGoogleCalendar: false,
          googleStatus: 'not_found',
          reason: 'Event was deleted or no longer exists in Google Calendar.'
        };
      }
      throw error;
    }
  }
}

module.exports = new GoogleCalendarService();
