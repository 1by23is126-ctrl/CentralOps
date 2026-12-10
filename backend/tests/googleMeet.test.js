const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-gmeet-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDataDir;
process.env.AI_PROVIDER = 'local-engine';

const googleCalendarService = require('../services/googleCalendarService');

const originalMethods = {
  createOrSyncEvent: googleCalendarService.createOrSyncEvent,
  updateCalendarEvent: googleCalendarService.updateCalendarEvent,
  deleteCalendarEvent: googleCalendarService.deleteCalendarEvent,
  getEventConferenceDetails: googleCalendarService.getEventConferenceDetails,
  getConnectionStatus: googleCalendarService.getConnectionStatus,
  readAllUserTokens: googleCalendarService.readAllUserTokens,
};

let activeMocks = {
  createOrSyncEvent: async () => ({
    googleEventId: 'g-evt-default',
    googleCalendarId: 'primary',
    googleCalendarHtmlLink: 'https://calendar.google.com/event?eid=default',
    syncStatus: 'SYNCED',
    syncError: null,
    lastSyncedAt: new Date().toISOString(),
    meetingLink: 'https://meet.google.com/def-ault-url',
    googleConferenceId: 'def-ault-url',
    conferenceRequestId: 'conf-default',
    meetStatus: 'ready',
    meetWarning: null,
  }),
  updateCalendarEvent: async (_userId, meeting) => ({
    googleEventId: meeting.googleEventId,
    googleCalendarId: 'primary',
    googleCalendarHtmlLink: `https://calendar.google.com/event?eid=${meeting.googleEventId}`,
    syncStatus: 'SYNCED',
    syncError: null,
    lastSyncedAt: new Date().toISOString(),
    meetingLink: meeting.meetingLink || 'https://meet.google.com/def-ault-url',
    googleConferenceId: 'def-ault-url',
    conferenceRequestId: meeting.conferenceRequestId || 'conf-default',
    meetStatus: 'ready',
    meetWarning: null,
  }),
  deleteCalendarEvent: async () => ({ deleted: true }),
  getEventConferenceDetails: async () => null,
  getConnectionStatus: async (userId) => ({
    configured: true,
    connected: true,
    connectedUserId: String(userId),
    calendarId: 'primary',
    defaultTimeZone: 'Asia/Kolkata',
    scopes: ['https://www.googleapis.com/auth/calendar.events'],
  }),
  readAllUserTokens: async () => ({ 1: {}, 2: {} }),
};

googleCalendarService.createOrSyncEvent = (...args) => activeMocks.createOrSyncEvent(...args);
googleCalendarService.updateCalendarEvent = (...args) => activeMocks.updateCalendarEvent(...args);
googleCalendarService.deleteCalendarEvent = (...args) => activeMocks.deleteCalendarEvent(...args);
googleCalendarService.getEventConferenceDetails = (...args) => activeMocks.getEventConferenceDetails(...args);
googleCalendarService.getConnectionStatus = (...args) => activeMocks.getConnectionStatus(...args);
googleCalendarService.readAllUserTokens = (...args) => activeMocks.readAllUserTokens(...args);

const seedData = require('../seedDatabase');
const app = require('../server');
const dbService = require('../utils/dbService');
const meetBackfillService = require('../services/meetBackfillService');

let server;
let baseUrl;
let managerToken;
let employeeToken;
let outsiderEmployeeToken;

async function apiReq(method, route, { token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function login(email, password) {
  const res = await apiReq('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.json)}`);
  return res.json.data.accessToken;
}

test.before(async () => {
  await seedData({ dataDir: tempDataDir });
  await new Promise((resolve) => {
    server = app.listen(Number(process.env.TEST_PORT) || 5201, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api`;

  managerToken = await login('rohan.iyer@nexoratech.in', 'Nexora@123');
  employeeToken = await login('ananya.menon@nexoratech.in', 'Nexora@123'); // User 3
  outsiderEmployeeToken = await login('kabir.sethi@nexoratech.in', 'Nexora@123'); // User 4
});

test.after(async () => {
  Object.assign(googleCalendarService, originalMethods);
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('Auto-generates Google Meet link, sends participant emails, persists, and enforces RBAC', async () => {
  let capturedSyncArgs = null;
  activeMocks.createOrSyncEvent = async (userId, eventData, attendees) => {
    capturedSyncArgs = { userId, eventData, attendees };
    return {
      googleEventId: 'g-evt-meet-101',
      googleCalendarId: 'primary',
      googleCalendarHtmlLink: 'https://calendar.google.com/calendar/event?eid=101',
      syncStatus: 'SYNCED',
      syncError: null,
      lastSyncedAt: new Date().toISOString(),
      meetingLink: 'https://meet.google.com/abc-defg-hij',
      googleConferenceId: 'abc-defg-hij',
      conferenceRequestId: eventData.conferenceRequestId,
      meetStatus: 'ready',
      meetWarning: null,
    };
  };

  const createRes = await apiReq('POST', '/meetings', {
    token: managerToken,
    body: {
      title: 'Architecture Meet Sync',
      description: 'Review Meet integration rollout',
      date: '2026-12-20',
      startTime: '11:00',
      endTime: '12:00',
      timeZone: 'Asia/Kolkata',
      location: 'Virtual',
      participants: ['3'],
      syncWithGoogle: true,
    },
  });

  assert.equal(createRes.status, 201);
  const created = createRes.json.data.meeting;
  assert.equal(created.meetingLink, 'https://meet.google.com/abc-defg-hij');
  assert.equal(created.meetStatus, 'ready');
  assert.equal(created.googleEventId, 'g-evt-meet-101');
  assert.equal(created.googleConferenceId, 'abc-defg-hij');
  assert.equal(created.syncStatus, 'SYNCED');
  assert.equal(capturedSyncArgs.eventData.generateMeet, true);
  assert.ok(
    capturedSyncArgs.attendees.some((a) => a.email === 'ananya.menon@nexoratech.in'),
    'Participant registered email must be passed for Google Calendar invitation'
  );

  // Invited participant can view the Meet link
  const participantGet = await apiReq('GET', `/meetings/${created.id}`, { token: employeeToken });
  assert.equal(participantGet.status, 200);
  assert.equal(participantGet.json.data.meeting.meetingLink, 'https://meet.google.com/abc-defg-hij');

  // Non-participant employee is denied access by RBAC
  const outsiderGet = await apiReq('GET', `/meetings/${created.id}`, { token: outsiderEmployeeToken });
  assert.equal(outsiderGet.status, 403);
});

test('Handles pending conference provisioning without fake URLs and resolves on detail fetch', async () => {
  activeMocks.createOrSyncEvent = async (_userId, eventData) => ({
    googleEventId: 'g-evt-pending-202',
    googleCalendarId: 'primary',
    googleCalendarHtmlLink: 'https://calendar.google.com/calendar/event?eid=202',
    syncStatus: 'SYNCED',
    syncError: null,
    lastSyncedAt: new Date().toISOString(),
    meetingLink: '',
    googleConferenceId: null,
    conferenceRequestId: eventData.conferenceRequestId,
    meetStatus: 'pending',
    meetWarning: 'Google Meet conference provisioning is still pending.',
  });

  const createRes = await apiReq('POST', '/meetings', {
    token: managerToken,
    body: {
      title: 'Pending Meet Conference',
      date: '2026-12-21',
      startTime: '14:00',
      endTime: '14:30',
      participants: ['3'],
      syncWithGoogle: true,
      generateMeet: true,
    },
  });

  assert.equal(createRes.status, 201);
  const created = createRes.json.data.meeting;
  assert.equal(created.meetingLink, '', 'Must never invent a fake Meet URL while pending');
  assert.equal(created.meetStatus, 'pending');
  assert.equal(created.syncStatus, 'SYNCED');
  assert.ok(createRes.json.data.warnings.some((w) => /pending/i.test(w)));

  // Simulate Google finishing conference creation asynchronously
  let lookupCalls = 0;
  activeMocks.getEventConferenceDetails = async () => {
    lookupCalls += 1;
    return {
      meetUrl: 'https://meet.google.com/pen-ding-ok1',
      googleConferenceId: 'pen-ding-ok1',
      meetStatus: 'ready',
    };
  };

  const detailRes = await apiReq('GET', `/meetings/${created.id}`, { token: employeeToken });
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.json.data.meeting.meetingLink, 'https://meet.google.com/pen-ding-ok1');
  assert.equal(detailRes.json.data.meeting.meetStatus, 'ready');
  assert.equal(lookupCalls, 1);

  // Subsequent fetch uses persisted Meet link without extra polling
  const secondDetail = await apiReq('GET', `/meetings/${created.id}`, { token: employeeToken });
  assert.equal(secondDetail.status, 200);
  assert.equal(secondDetail.json.data.meeting.meetingLink, 'https://meet.google.com/pen-ding-ok1');
  assert.equal(lookupCalls, 1);
});

test('Rescheduling updates existing event without duplicates and cancellation removes Calendar event', async () => {
  let createCalls = 0;
  let updateCalls = 0;
  let deleteCalls = 0;

  activeMocks.createOrSyncEvent = async (_userId, eventData) => {
    createCalls += 1;
    return {
      googleEventId: 'g-evt-resched-303',
      googleCalendarId: 'primary',
      googleCalendarHtmlLink: 'https://calendar.google.com/calendar/event?eid=303',
      syncStatus: 'SYNCED',
      syncError: null,
      lastSyncedAt: new Date().toISOString(),
      meetingLink: 'https://meet.google.com/res-ched-303',
      googleConferenceId: 'res-ched-303',
      conferenceRequestId: eventData.conferenceRequestId,
      meetStatus: 'ready',
      meetWarning: null,
    };
  };

  activeMocks.updateCalendarEvent = async (_userId, meeting) => {
    updateCalls += 1;
    return {
      googleEventId: meeting.googleEventId,
      googleCalendarId: 'primary',
      googleCalendarHtmlLink: 'https://calendar.google.com/calendar/event?eid=303',
      syncStatus: 'SYNCED',
      syncError: null,
      lastSyncedAt: new Date().toISOString(),
      meetingLink: meeting.meetingLink || 'https://meet.google.com/res-ched-303',
      googleConferenceId: 'res-ched-303',
      conferenceRequestId: meeting.conferenceRequestId,
      meetStatus: 'ready',
      meetWarning: null,
    };
  };

  activeMocks.deleteCalendarEvent = async (_userId, meeting) => {
    deleteCalls += 1;
    assert.equal(meeting.googleEventId, 'g-evt-resched-303');
    return { deleted: true };
  };

  const createRes = await apiReq('POST', '/meetings', {
    token: managerToken,
    body: {
      title: 'Reschedule Sync Test',
      date: '2026-12-22',
      startTime: '09:30',
      endTime: '10:30',
      participants: ['3'],
      syncWithGoogle: true,
    },
  });
  assert.equal(createRes.status, 201);
  const meetingId = createRes.json.data.meeting.id;

  const rescheduleRes = await apiReq('PUT', `/meetings/${meetingId}`, {
    token: managerToken,
    body: {
      startTime: '15:00',
      endTime: '16:00',
    },
  });
  assert.equal(rescheduleRes.status, 200);
  assert.equal(createCalls, 1, 'Rescheduling must not create a duplicate Google Calendar event');
  assert.equal(updateCalls, 1, 'Rescheduling must update the existing Google Calendar event');
  assert.equal(rescheduleRes.json.data.meeting.googleEventId, 'g-evt-resched-303');
  assert.equal(rescheduleRes.json.data.meeting.meetingLink, 'https://meet.google.com/res-ched-303');

  const cancelRes = await apiReq('PUT', `/meetings/${meetingId}`, {
    token: managerToken,
    body: { status: 'cancelled' },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(deleteCalls, 1, 'Cancelling must delete the linked Google Calendar event');
  assert.equal(cancelRes.json.data.meeting.status, 'cancelled');
  assert.equal(cancelRes.json.data.meeting.googleEventId, null);
  assert.ok(!cancelRes.json.data.meeting.meetingLink);
});

test('Handles Google Calendar API failures gracefully and recovers via retry sync', async () => {
  activeMocks.createOrSyncEvent = async () => {
    throw new Error('Google Calendar rate limit exceeded');
  };

  const createRes = await apiReq('POST', '/meetings', {
    token: managerToken,
    body: {
      title: 'Failure Recovery Test',
      date: '2026-12-23',
      startTime: '16:00',
      endTime: '17:00',
      participants: ['3'],
      syncWithGoogle: true,
      generateMeet: true,
    },
  });

  assert.equal(createRes.status, 201);
  const failed = createRes.json.data.meeting;
  assert.equal(failed.syncStatus, 'FAILED');
  assert.equal(failed.meetStatus, 'failed');
  assert.ok(!failed.meetingLink);
  assert.match(failed.syncError, /rate limit/i);

  activeMocks.createOrSyncEvent = async (_userId, eventData) => ({
    googleEventId: 'g-evt-retry-404',
    googleCalendarId: 'primary',
    googleCalendarHtmlLink: 'https://calendar.google.com/calendar/event?eid=404',
    syncStatus: 'SYNCED',
    syncError: null,
    lastSyncedAt: new Date().toISOString(),
    meetingLink: 'https://meet.google.com/ret-ryok-404',
    googleConferenceId: 'ret-ryok-404',
    conferenceRequestId: eventData.conferenceRequestId,
    meetStatus: 'ready',
    meetWarning: null,
  });

  const retryRes = await apiReq('POST', `/meetings/${failed.id}/calendar/retry`, {
    token: managerToken,
  });
  assert.equal(retryRes.status, 200);
  assert.equal(retryRes.json.data.meeting.syncStatus, 'SYNCED');
  assert.equal(retryRes.json.data.meeting.meetStatus, 'ready');
  assert.equal(retryRes.json.data.meeting.meetingLink, 'https://meet.google.com/ret-ryok-404');
});

test('meetBackfillService safely backfills eligible scheduled meetings idempotently', async () => {
  await seedData({ dataDir: tempDataDir });

  // Reset seed meetings cleanly and mark meeting 3 as already linked & keep completed 1,2 untouched
  const allMeetings = await dbService.findAll('meetings');
  const meeting3 = allMeetings.find((m) => m.id === '3');
  const meeting4 = allMeetings.find((m) => m.id === '4');
  const meeting5 = allMeetings.find((m) => m.id === '5');
  assert.ok(meeting3 && meeting4 && meeting5);

  await dbService.update('meetings', '3', {
    meetingLink: 'https://meet.google.com/pre-exis-tng',
    meetStatus: 'ready',
    googleEventId: 'existing-evt-3',
  });
  // Existing Google event on #6 without a Meet link yet should preserve googleEventId
  await dbService.update('meetings', '6', {
    googleEventId: 'existing-evt-6',
    googleOwnerUserId: '1',
  });

  // Restrict connected accounts to User 1 (admin) and User 2 (manager)
  activeMocks.readAllUserTokens = async () => ({ 1: {}, 2: {} });
  activeMocks.getConnectionStatus = async (userId) => ({
    configured: true,
    connected: userId === '1' || userId === '2',
    connectedUserId: String(userId),
    calendarId: 'primary',
    defaultTimeZone: 'Asia/Kolkata',
    scopes: ['https://www.googleapis.com/auth/calendar.events'],
  });

  const syncCalls = [];
  let seq = 0;
  activeMocks.createOrSyncEvent = async (ownerId, eventData) => {
    seq += 1;
    syncCalls.push({ ownerId, id: eventData.id, googleEventId: eventData.googleEventId || null });
    // Simulate meeting 5 returning pending first, then resolving via polling
    if (eventData.id === '5') {
      return {
        googleEventId: 'bf-evt-5',
        googleCalendarId: 'primary',
        googleCalendarHtmlLink: 'https://calendar.google.com/event?eid=bf5',
        syncStatus: 'SYNCED',
        syncError: null,
        lastSyncedAt: new Date().toISOString(),
        meetingLink: '',
        googleConferenceId: null,
        conferenceRequestId: eventData.conferenceRequestId,
        meetStatus: 'pending',
        meetWarning: 'Pending provisioning',
      };
    }
    const slug = ['aaa-bbbb-ccc', 'ddd-eeee-fff', 'ggg-hhhh-jjj', 'kkk-mmmm-nnn'][seq % 4];
    return {
      googleEventId: eventData.googleEventId || `bf-evt-${eventData.id}`,
      googleCalendarId: 'primary',
      googleCalendarHtmlLink: `https://calendar.google.com/event?eid=${eventData.id}`,
      syncStatus: 'SYNCED',
      syncError: null,
      lastSyncedAt: new Date().toISOString(),
      meetingLink: `https://meet.google.com/${eventData.id}00-${slug.slice(4)}`,
      googleConferenceId: `${eventData.id}00-${slug.slice(4)}`,
      conferenceRequestId: eventData.conferenceRequestId,
      meetStatus: 'ready',
      meetWarning: null,
    };
  };

  activeMocks.getEventConferenceDetails = async (_ownerId, m) => {
    if (m.id === '5') {
      return {
        meetUrl: 'https://meet.google.com/500-pend-res',
        googleConferenceId: '500-pend-res',
        meetStatus: 'ready',
      };
    }
    return { meetUrl: null, meetStatus: 'none', googleConferenceId: null };
  };

  // Use cutoff date matching earliest seeded scheduled meeting (today in seeded tests)
  const earliestScheduledDate = [meeting3.date, meeting4.date, meeting5.date].sort()[0];
  const quietLogger = { log: () => {}, warn: () => {}, error: () => {} };

  const firstSummary = await meetBackfillService.backfillScheduledMeetings({
    todayYMD: earliestScheduledDate,
    pendingPollAttempts: 2,
    pendingPollDelayMs: 5,
    retryDelayMs: 5,
    logger: quietLogger,
  });

  // Meetings 1 & 2 completed; 3 already linked; 4,5,6,7 eligible -> all 4 updated!
  assert.equal(firstSummary.totalChecked, 7);
  assert.equal(firstSummary.skippedNonScheduled, 2);
  assert.equal(firstSummary.alreadyLinked, 1);
  assert.equal(firstSummary.eligible, 4);
  assert.equal(firstSummary.updated, 4);
  assert.equal(firstSummary.failed, 0);

  // Verify existing googleEventId preserved on #6 & organizer used on #4 vs admin fallback on #5
  const call6 = syncCalls.find((c) => c.id === '6');
  const call4 = syncCalls.find((c) => c.id === '4');
  const call5 = syncCalls.find((c) => c.id === '5');
  assert.equal(call6.googleEventId, 'existing-evt-6');
  assert.equal(call4.ownerId, '2');
  assert.equal(call5.ownerId, '1');

  // Verify original fields preserved & unique Meet links persisted
  const afterMeetings = await dbService.findAll('meetings');
  const after1 = afterMeetings.find((m) => m.id === '1');
  const after4 = afterMeetings.find((m) => m.id === '4');
  const after5 = afterMeetings.find((m) => m.id === '5');
  assert.ok(!after1.meetingLink, 'Completed meeting #1 must not be modified');
  assert.equal(after4.title, meeting4.title);
  assert.deepEqual(after4.participants, meeting4.participants);
  assert.equal(after4.startTime, meeting4.startTime);
  assert.equal(after5.meetingLink, 'https://meet.google.com/500-pend-res');

  // Running backfill a second time must be 100% idempotent with zero Google API sync calls
  const callsBeforeSecond = syncCalls.length;
  const secondSummary = await meetBackfillService.backfillScheduledMeetings({
    todayYMD: earliestScheduledDate,
    logger: quietLogger,
  });
  assert.equal(secondSummary.eligible, 0);
  assert.equal(secondSummary.alreadyLinked, 5);
  assert.equal(syncCalls.length, callsBeforeSecond);
});
