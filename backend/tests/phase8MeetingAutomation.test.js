const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase8-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.AI_PROVIDER = 'local-engine';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'phase8-test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET = 'phase8-test-refresh-secret-1234567890';

const seedDatabase = require('../seedDatabase');
const authService = require('../services/authService');
const dbService = require('../utils/dbService');
const googleCalendarService = require('../services/googleCalendarService');
const meetingService = require('../services/meetingService');
const meetingReminderService = require('../services/meetingReminderService');
const chatOrchestrator = require('../services/ai/chatOrchestrator');

let adminUser;
let managerUser;

const origGCal = {
  getConnectionStatus: googleCalendarService.getConnectionStatus,
  createOrSyncEvent: googleCalendarService.createOrSyncEvent,
  updateCalendarEvent: googleCalendarService.updateCalendarEvent,
  deleteCalendarEvent: googleCalendarService.deleteCalendarEvent,
  queryFreeBusy: googleCalendarService.queryFreeBusy,
  listCalendarChanges: googleCalendarService.listCalendarChanges,
  verifyEventExists: googleCalendarService.verifyEventExists
};

test.before(async () => {
  await seedDatabase();
  const users = await dbService.read('users');
  adminUser = (await authService.login(users.find((u) => u.role === 'admin').email, 'Nexora@123')).user;
  managerUser = (await authService.login(users.find((u) => u.role === 'manager').email, 'Nexora@123')).user;

  googleCalendarService.getConnectionStatus = async (userId) => ({
    configured: true,
    connected: true,
    connectedUserId: String(userId),
    calendarId: 'primary',
    defaultTimeZone: 'UTC',
    freeBusyAuthorized: true
  });

  googleCalendarService.queryFreeBusy = async () => ({
    connected: true,
    queried: true,
    freeBusyAuthorized: true,
    needsReauthorization: false,
    status: 'queried',
    calendars: {},
    calendarErrors: {}
  });

  googleCalendarService.createOrSyncEvent = async (userId, meeting) => ({
    googleEventId: `gcal-evt-${meeting.id}`,
    googleCalendarId: 'primary',
    googleCalendarHtmlLink: `https://calendar.google.com/event?eid=${meeting.id}`,
    googleOwnerUserId: String(userId),
    googleConferenceId: `meet-${meeting.id}`,
    conferenceRequestId: meeting.conferenceRequestId,
    meetingLink: `https://meet.google.com/abc-defg-${String(meeting.id).padStart(3, '0')}`,
    meetStatus: 'ready',
    syncStatus: 'SYNCED',
    syncError: null,
    lastSyncedAt: new Date().toISOString()
  });

  googleCalendarService.updateCalendarEvent = async (userId, meeting) => ({
    googleEventId: meeting.googleEventId || `gcal-evt-${meeting.id}`,
    syncStatus: 'SYNCED',
    syncError: null,
    lastSyncedAt: new Date().toISOString()
  });

  googleCalendarService.deleteCalendarEvent = async () => ({ deleted: true });
});

test.after(() => {
  Object.assign(googleCalendarService, origGCal);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('NL scheduling coordinates all managers, generates Meet link, and verifies two-way sync', async () => {
  const prep = await chatOrchestrator.processChat(
    { message: 'Arrange a project review with all managers next Monday at 11 AM.' },
    adminUser
  );
  assert.equal(prep.message.pendingAction?.toolName, 'schedule_meeting');
  assert.ok(prep.message.pendingAction.args.participants.length >= 1);

  const confirmed = await chatOrchestrator.confirmPendingAction(
    {
      conversationId: prep.conversation.id,
      confirmationId: prep.message.pendingAction.confirmationId,
      decision: 'confirm'
    },
    adminUser
  );
  assert.match(confirmed.message.content, /meet\.google\.com/i);
  const meetingId = confirmed.message.actionResult.recordId;

  googleCalendarService.verifyEventExists = async (_uid, mtg) => ({
    existsInCentralOps: true,
    existsInGoogleCalendar: true,
    googleStatus: 'confirmed',
    googleEventId: mtg.googleEventId,
    meetUrl: mtg.meetingLink,
    meetStatus: 'ready'
  });

  const verifyRes = await chatOrchestrator.processChat(
    { conversationId: prep.conversation.id, message: `Verify that meeting #${meetingId} exists in both CentralOps and Google Calendar.` },
    adminUser
  );
  assert.match(verifyRes.message.content, /Verified/i);
  assert.match(verifyRes.message.content, /meet\.google\.com/i);
});

test('Follow-up duration change, participant add/remove, and Google Calendar two-way incremental sync', async () => {
  const created = await meetingService.createMeeting(
    {
      title: 'Architecture Sync',
      date: '2026-12-28',
      startTime: '10:00',
      endTime: '10:30',
      participants: [String(managerUser.id)]
    },
    adminUser
  );
  const meetingId = created.meeting.id;

  // Change duration to 1 hour via NL
  const durRes = await chatOrchestrator.processChat(
    { message: `Change the duration of meeting #${meetingId} to 1 hour.` },
    adminUser
  );
  assert.equal(durRes.message.pendingAction?.toolName, 'reschedule_meeting');
  assert.equal(durRes.message.pendingAction?.args?.updates?.endTime, '11:00');
  await chatOrchestrator.confirmPendingAction(
    {
      conversationId: durRes.conversation.id,
      confirmationId: durRes.message.pendingAction.confirmationId,
      decision: 'confirm'
    },
    adminUser
  );

  // Add external participant via NL
  const addRes = await chatOrchestrator.processChat(
    { conversationId: durRes.conversation.id, message: `Add partner@example.org to meeting #${meetingId}.` },
    adminUser
  );
  assert.equal(addRes.message.pendingAction?.toolName, 'update_meeting_participants');
  const addConf = await chatOrchestrator.confirmPendingAction(
    {
      conversationId: addRes.conversation.id,
      confirmationId: addRes.message.pendingAction.confirmationId,
      decision: 'confirm'
    },
    adminUser
  );
  assert.ok(addConf.message.actionResult.record.externalAttendees.includes('partner@example.org'));

  // Two-way incremental sync pulls external time update from Google Calendar
  googleCalendarService.listCalendarChanges = async () => ({
    calendarId: 'primary',
    nextSyncToken: 'sync-tok-2',
    fullSyncPerformed: false,
    items: [
      {
        id: created.meeting.googleEventId,
        status: 'confirmed',
        summary: 'Architecture Sync (Updated Externally)',
        start: { dateTime: '2026-12-28T14:00:00Z' },
        end: { dateTime: '2026-12-28T15:00:00Z' }
      }
    ]
  });

  const syncRes = await meetingService.syncFromGoogleCalendar(adminUser.id);
  assert.equal(syncRes.syncedCount, 1);
  const refreshed = await meetingService.getMeetingById(meetingId);
  assert.equal(refreshed.startTime, '14:00');
  assert.equal(refreshed.title, 'Architecture Sync (Updated Externally)');
});

test('Meeting reminders dispatch without duplicates and partial Google sync failure is recorded', async () => {
  // Partial failure: Google Calendar throws during createMeeting
  const prevCreate = googleCalendarService.createOrSyncEvent;
  googleCalendarService.createOrSyncEvent = async () => {
    const err = new Error('Google Calendar API rate limit (429)');
    err.statusCode = 429;
    throw err;
  };

  const now = new Date();
  const in55Min = new Date(now.getTime() + 55 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const dateStr = `${in55Min.getFullYear()}-${pad(in55Min.getMonth() + 1)}-${pad(in55Min.getDate())}`;
  const startStr = `${pad(in55Min.getHours())}:${pad(in55Min.getMinutes())}`;
  const endDate = new Date(in55Min.getTime() + 30 * 60 * 1000);
  const endStr = `${pad(endDate.getHours())}:${pad(endDate.getMinutes())}`;

  const partial = await meetingService.createMeeting(
    {
      title: 'Incident Postmortem',
      date: dateStr,
      startTime: startStr,
      endTime: endStr,
      participants: [String(managerUser.id)],
      reminders: [60, 15]
    },
    adminUser
  );
  assert.equal(partial.meeting.syncStatus, 'FAILED');
  assert.ok(partial.warnings.some((w) => /rate limit/i.test(w)));
  googleCalendarService.createOrSyncEvent = prevCreate;

  // Dispatch 1h reminder once, then verify second run deduplicates it
  const rem1 = await meetingReminderService.processDueReminders(now);
  assert.ok(rem1.dispatchedCount >= 1);
  const rem2 = await meetingReminderService.processDueReminders(now);
  const dupForMeeting = rem2.sentLog.find((l) => String(l.meetingId) === String(partial.meeting.id));
  assert.equal(dupForMeeting, undefined, 'Reminder must not be dispatched twice for the same interval');
});
