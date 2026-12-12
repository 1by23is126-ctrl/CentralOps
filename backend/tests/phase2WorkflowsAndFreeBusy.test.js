const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase2-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDataDir;
process.env.AI_PROVIDER = 'openai';
process.env.OPENAI_MODEL = 'gpt-4o';
process.env.AI_TIMEOUT_MS = '3000';
process.env.AI_TOOL_TIMEOUT_MS = '3000';
process.env.AI_MAX_TOOL_STEPS = '4';

const seedData = require('../seedDatabase');
const googleCalendarService = require('../services/googleCalendarService');
const { actionRegistry } = require('../services/ai/actionRegistry');
const { aiProvider } = require('../services/ai/aiProvider');
const chatOrchestrator = require('../services/ai/chatOrchestrator');
const db = require('../utils/dbService');
const app = require('../server');

let appServer;
let appBaseUrl;
let mockLLMServer;
let mockLLMBaseUrl;
let mockHandler = null;

let adminToken;
let managerToken;
let employeeToken;

const origCalendarMethods = {
  getConnectionStatus: googleCalendarService.getConnectionStatus,
  getAuthorizedCalendarClient: googleCalendarService.getAuthorizedCalendarClient,
  createOrSyncEvent: googleCalendarService.createOrSyncEvent
};

let freeBusyMockResponse = { calendars: {} };
let freeBusyMockError = null;
let mockGrantedScopes = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.events.freebusy'
];
let mockConnected = true;
let lastFreeBusyQuery = null;

async function apiReq(method, route, { token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${appBaseUrl}${route}`, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

async function login(email, password) {
  const res = await apiReq('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200);
  return { token: res.json.data.accessToken, user: res.json.data.user };
}

test.before(async () => {
  await seedData({ dataDir: tempDataDir });

  googleCalendarService.getConnectionStatus = async (userId) => ({
    configured: true,
    connected: mockConnected,
    connectedUserId: String(userId),
    calendarId: 'primary',
    defaultTimeZone: 'Asia/Kolkata',
    scopes: [
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/calendar.events.freebusy'
    ],
    grantedScopes: mockConnected ? [...mockGrantedScopes] : [],
    freeBusyAuthorized: mockConnected && mockGrantedScopes.includes('https://www.googleapis.com/auth/calendar.events.freebusy'),
    needsReauthorization: mockConnected && !mockGrantedScopes.includes('https://www.googleapis.com/auth/calendar.events.freebusy'),
    missingScopes: mockConnected
      ? [
          'https://www.googleapis.com/auth/calendar.events',
          'https://www.googleapis.com/auth/calendar.events.freebusy'
        ].filter((s) => !mockGrantedScopes.includes(s))
      : [
          'https://www.googleapis.com/auth/calendar.events',
          'https://www.googleapis.com/auth/calendar.events.freebusy'
        ]
  });

  googleCalendarService.getAuthorizedCalendarClient = async () => ({
    freebusy: {
      query: async (params) => {
        lastFreeBusyQuery = params?.requestBody || params;
        if (freeBusyMockError) {
          throw freeBusyMockError;
        }
        return { data: freeBusyMockResponse };
      }
    }
  });

  googleCalendarService.createOrSyncEvent = async (_uid, mtg) => ({
    googleEventId: `g-p2-${mtg.id}`,
    googleCalendarId: 'primary',
    googleCalendarHtmlLink: `https://calendar.google.com/event?eid=${mtg.id}`,
    meetingLink: `https://meet.google.com/p2-meet-${mtg.id}`,
    googleConferenceId: `p2-meet-${mtg.id}`,
    conferenceRequestId: mtg.conferenceRequestId || `conf-${mtg.id}`,
    meetStatus: 'ready',
    meetWarning: null,
    syncStatus: 'SYNCED',
    syncError: null,
    lastSyncedAt: new Date().toISOString()
  });

  mockLLMServer = http.createServer((req, res) => {
    let rawBody = '';
    req.on('data', (chunk) => {
      rawBody += chunk;
    });
    req.on('end', () => {
      let parsedBody = {};
      try {
        parsedBody = JSON.parse(rawBody || '{}');
      } catch {
        parsedBody = { rawBody };
      }
      if (typeof mockHandler === 'function') {
        try {
          return mockHandler({ url: req.url, method: req.method, body: parsedBody }, res);
        } catch (err) {
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: { message: err?.message || 'Mock error' } }));
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
    });
  });

  await new Promise((resolve) => mockLLMServer.listen(0, '127.0.0.1', resolve));
  mockLLMBaseUrl = `http://127.0.0.1:${mockLLMServer.address().port}/v1`;
  process.env.OPENAI_BASE_URL = mockLLMBaseUrl;
  process.env.OPENAI_API_KEY = 'sk-test-phase2-secret';

  await new Promise((resolve) => {
    appServer = app.listen(0, '127.0.0.1', resolve);
  });
  appBaseUrl = `http://127.0.0.1:${appServer.address().port}/api`;

  adminToken = (await login('arjun.rao@nexoratech.in', 'Nexora@123')).token;
  managerToken = (await login('rohan.iyer@nexoratech.in', 'Nexora@123')).token;
  employeeToken = (await login('ananya.menon@nexoratech.in', 'Nexora@123')).token;
});

test.after(async () => {
  Object.assign(googleCalendarService, origCalendarMethods);
  await Promise.all([
    new Promise((resolve) => appServer.close(resolve)),
    new Promise((resolve) => mockLLMServer.close(resolve))
  ]);
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('Google Calendar FreeBusy enforces least-privilege scope, detects conflicts, and reports Unknown/Not Verified on missing permissions or errors', async () => {
  // Confirm calendar.events preserved AND least-privilege calendar.events.freebusy scope added
  assert.deepEqual(googleCalendarService.getOAuthConfig().scopes, [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.events.freebusy'
  ]);

  const testDate = '2026-12-22';

  // A. Legacy token with ONLY calendar.events must NOT report participant as available
  mockConnected = true;
  mockGrantedScopes = ['https://www.googleapis.com/auth/calendar.events'];
  freeBusyMockError = null;
  const legacyRes = await apiReq('POST', '/meetings/availability', {
    token: managerToken,
    body: { date: testDate, startTime: '14:00', endTime: '15:00', timeZone: 'Asia/Kolkata', participantIds: ['3'] }
  });
  assert.equal(legacyRes.status, 200);
  const legacyAvail = legacyRes.json.data.availability;
  assert.equal(legacyAvail.availabilityStatus, 'unknown_not_verified');
  assert.equal(legacyAvail.available, null, 'Must never return available=true when FreeBusy permission is missing');
  assert.equal(legacyAvail.statusLabel, 'Unknown / Not Verified');
  assert.equal(legacyAvail.googleFreeBusy.needsReauthorization, true);
  assert.ok(legacyAvail.googleFreeBusy.missingScopes.includes('https://www.googleapis.com/auth/calendar.events.freebusy'));
  assert.ok(legacyAvail.participantStatuses.every((p) => p.status === 'unknown_not_verified'));

  // B. 403 insufficientPermissions from Google API is handled explicitly as Unknown / Not Verified + reauth required
  mockGrantedScopes = [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.events.freebusy'
  ];
  const scopeErr = new Error('Request had insufficient authentication scopes.');
  scopeErr.code = 403;
  freeBusyMockError = scopeErr;
  const permErrRes = await apiReq('POST', '/meetings/availability', {
    token: managerToken,
    body: { date: testDate, startTime: '14:00', endTime: '15:00', timeZone: 'Asia/Kolkata', participantIds: ['3'] }
  });
  assert.equal(permErrRes.status, 200);
  assert.equal(permErrRes.json.data.availability.availabilityStatus, 'unknown_not_verified');
  assert.equal(permErrRes.json.data.availability.available, null);
  assert.equal(permErrRes.json.data.availability.googleFreeBusy.needsReauthorization, true);
  assert.equal(permErrRes.json.data.availability.googleFreeBusy.status, 'insufficient_permissions');
  freeBusyMockError = null;

  // C. Disconnected Google Calendar account reports Unknown / Not Verified
  mockConnected = false;
  const disconnRes = await apiReq('POST', '/meetings/availability', {
    token: managerToken,
    body: { date: testDate, startTime: '14:00', endTime: '15:00', timeZone: 'Asia/Kolkata', participantIds: ['3'] }
  });
  assert.equal(disconnRes.status, 200);
  assert.equal(disconnRes.json.data.availability.availabilityStatus, 'unknown_not_verified');
  assert.equal(disconnRes.json.data.availability.available, null);
  assert.equal(disconnRes.json.data.availability.googleFreeBusy.connected, false);
  mockConnected = true;

  // D. Per-calendar error (e.g. external/unshared attendee) marks that attendee Unknown / Not Verified
  freeBusyMockResponse = {
    calendars: {
      primary: { busy: [] },
      'ananya.menon@nexoratech.in': { errors: [{ domain: 'calendar', reason: 'notFound' }] }
    }
  };
  const calErrRes = await apiReq('POST', '/meetings/availability', {
    token: managerToken,
    body: { date: testDate, startTime: '14:00', endTime: '15:00', timeZone: 'Asia/Kolkata', participantIds: ['3'] }
  });
  assert.equal(calErrRes.status, 200);
  assert.equal(calErrRes.json.data.availability.availabilityStatus, 'unknown_not_verified');
  assert.equal(calErrRes.json.data.availability.available, null);
  const ananyaStatus = calErrRes.json.data.availability.participantStatuses.find((p) => p.userId === '3');
  assert.equal(ananyaStatus.status, 'unknown_not_verified');
  assert.match(ananyaStatus.verificationReason, /notFound/);

  // E. Verified clean FreeBusy detects busy conflict AND verifies conflict-free window as available: true
  freeBusyMockResponse = {
    calendars: {
      primary: { busy: [] },
      'ananya.menon@nexoratech.in': {
        busy: [
          {
            start: '2026-12-22T05:30:00.000Z',
            end: '2026-12-22T06:30:00.000Z'
          }
        ]
      }
    }
  };

  // Verify real createAuthUrl requests both calendar.events and least-privilege calendar.events.freebusy with consent
  const prevCid = process.env.GOOGLE_CLIENT_ID;
  const prevCsec = process.env.GOOGLE_CLIENT_SECRET;
  const prevRedir = process.env.GOOGLE_REDIRECT_URI;
  process.env.GOOGLE_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_REDIRECT_URI = 'http://localhost:5000/api/meetings/google/oauth/callback';
  try {
    const authUrl = googleCalendarService.createAuthUrl('1');
    const parsedUrl = new URL(authUrl);
    const scopesParam = parsedUrl.searchParams.get('scope') || '';
    assert.ok(scopesParam.includes('https://www.googleapis.com/auth/calendar.events'));
    assert.ok(scopesParam.includes('https://www.googleapis.com/auth/calendar.events.freebusy'));
    assert.equal(parsedUrl.searchParams.get('prompt'), 'consent');
    assert.equal(parsedUrl.searchParams.get('include_granted_scopes'), 'true');

    assert.equal(googleCalendarService.hasFreeBusyScope('https://www.googleapis.com/auth/calendar.events'), false);
    assert.equal(googleCalendarService.hasFreeBusyScope('https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy'), true);
    assert.equal(googleCalendarService.hasCalendarEventsScope('https://www.googleapis.com/auth/calendar.events'), true);
  } finally {
    if (prevCid === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevCid;
    if (prevCsec === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = prevCsec;
    if (prevRedir === undefined) delete process.env.GOOGLE_REDIRECT_URI;
    else process.env.GOOGLE_REDIRECT_URI = prevRedir;
  }

  // 1. Manager checks availability via REST API
  const availRes = await apiReq('POST', '/meetings/availability', {
    token: managerToken,
    body: {
      date: testDate,
      startTime: '11:00',
      endTime: '12:00',
      timeZone: 'Asia/Kolkata',
      participantIds: ['3'] // Ananya Menon
    }
  });

  assert.equal(availRes.status, 200);
  const avail = availRes.json.data.availability;
  assert.equal(avail.available, false, 'Google Calendar FreeBusy busy block should trigger conflict');
  assert.equal(avail.availabilityStatus, 'conflict');
  assert.ok(avail.googleFreeBusy.queried);
  assert.ok(avail.conflicts.some((c) => c.source === 'google_calendar' && c.participantEmail === 'ananya.menon@nexoratech.in'));
  assert.ok(avail.suggestedAlternatives.length > 0);
  assert.equal(avail.suggestedAlternatives[0].available, true);
  assert.equal(avail.suggestedAlternatives[0].status, 'verified_available');
  assert.ok(avail.suggestedAlternatives.every((s) => !(s.startTime === '11:00' && s.endTime === '12:00')));
  assert.ok(lastFreeBusyQuery.items.some((i) => i.id === 'ananya.menon@nexoratech.in'));

  // 2. Strict conflict rejection (rejectOnConflict: true) blocks creation cleanly
  const beforeCount = (await db.findAll('meetings')).length;
  const rejectRes = await apiReq('POST', '/meetings', {
    token: managerToken,
    body: {
      title: 'Conflicting Design Review',
      date: testDate,
      startTime: '11:00',
      endTime: '12:00',
      timeZone: 'Asia/Kolkata',
      participants: ['3'],
      rejectOnConflict: true
    }
  });
  assert.equal(rejectRes.status, 409);
  assert.equal((await db.findAll('meetings')).length, beforeCount);

  // 3. Employee blocked from /meetings/availability (403)
  const empRes = await apiReq('POST', '/meetings/availability', {
    token: employeeToken,
    body: { date: testDate, startTime: '14:00', endTime: '15:00' }
  });
  assert.equal(empRes.status, 403);

  // 4. Manager cannot probe availability for employee outside managed team (403)
  const allEmployees = await db.findAll('employees');
  const outsideEmp = allEmployees.find((e) => e.department === 'Human Resources' && e.status === 'active');
  if (outsideEmp) {
    const scopeRes = await apiReq('POST', '/meetings/availability', {
      token: managerToken,
      body: { date: testDate, startTime: '14:00', endTime: '15:00', participantIds: [String(outsideEmp.userId)] }
    });
    assert.equal(scopeRes.status, 403);
  }
});

test('Multi-step business workflow checks FreeBusy availability, adapts to open slot, proposes multi-step confirmation, and verifies persisted records', async () => {
  const testDate = '2026-12-23';
  freeBusyMockResponse = {
    calendars: {
      primary: { busy: [] },
      'rohan.iyer@nexoratech.in': {
        busy: [
          {
            start: '2026-12-23T04:00:00.000Z', // 09:30 Asia/Kolkata
            end: '2026-12-23T05:00:00.000Z' // 10:30 Asia/Kolkata
          }
        ]
      }
    }
  };

  let turn = 0;
  mockHandler = (req, res) => {
    turn += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });

    if (turn === 1) {
      // Step 1: Check availability at 09:30 (conflicting)
      return res.end(
        JSON.stringify({
          id: 'chatcmpl-wf1',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_avail_1',
                    type: 'function',
                    function: {
                      name: 'check_meeting_availability',
                      arguments: JSON.stringify({
                        date: testDate,
                        startTime: '09:30',
                        endTime: '10:30',
                        timeZone: 'Asia/Kolkata',
                        participantIds: ['2', '3']
                      })
                    }
                  }
                ]
              },
              finish_reason: 'tool_calls'
            }
          ]
        })
      );
    }

    if (turn === 2) {
      const toolMsgs = req.body.messages.filter((m) => m.role === 'tool');
      assert.equal(toolMsgs.length, 1);
      const availOut = JSON.parse(toolMsgs[0].content);
      assert.equal(availOut.status, 'succeeded');
      assert.equal(availOut.data.available, false);
      const chosenSlot = availOut.data.suggestedAlternatives[0];
      assert.ok(chosenSlot, 'Availability check returns conflict-free suggested alternative');

      // Step 2: Propose multi-step mutation using the verified open slot + announcement
      return res.end(
        JSON.stringify({
          id: 'chatcmpl-wf2',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_sched_open',
                    type: 'function',
                    function: {
                      name: 'schedule_meeting',
                      arguments: JSON.stringify({
                        title: 'Leadership Sprint Alignment',
                        date: chosenSlot.date,
                        startTime: chosenSlot.startTime,
                        endTime: chosenSlot.endTime,
                        participants: ['2', '3']
                      })
                    }
                  },
                  {
                    id: 'call_announce_sync',
                    type: 'function',
                    function: {
                      name: 'create_announcement',
                      arguments: JSON.stringify({
                        title: 'Leadership Sprint Alignment Scheduled',
                        message: `Sync confirmed for ${chosenSlot.date} ${chosenSlot.startTime}-${chosenSlot.endTime}.`,
                        department: 'Engineering'
                      })
                    }
                  }
                ]
              },
              finish_reason: 'tool_calls'
            }
          ]
        })
      );
    }

    return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Unexpected turn' } }] }));
  };

  const beforeMeetings = (await db.findAll('meetings')).length;
  const beforeNotifs = (await db.findAll('notifications')).length;

  const chatRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: {
      message: `Prepare engineering alignment on ${testDate} with Rohan Iyer and Ananya Menon and announce it once slot is free.`
    }
  });

  assert.equal(chatRes.status, 200);
  assert.equal(turn, 2);
  const pending = chatRes.json.data.message.pendingAction;
  assert.ok(pending);
  assert.equal(pending.isMultiStep, true);
  assert.equal(pending.steps.length, 2);
  assert.equal((await db.findAll('meetings')).length, beforeMeetings, 'No writes prior to confirmation');

  // Confirm execution
  const confirmRes = await apiReq('POST', '/ai/actions/confirm', {
    token: adminToken,
    body: {
      conversationId: chatRes.json.data.conversation.id,
      confirmationId: pending.confirmationId
    }
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.json.data.result.isMultiStep, true);
  assert.equal(confirmRes.json.data.result.partialFailure, false);
  assert.equal((await db.findAll('meetings')).length, beforeMeetings + 1);
  assert.ok((await db.findAll('notifications')).length > beforeNotifs);
});

test('Malformed tool JSON self-correction, configurable maxToolSteps cap, tool timeout, partial failure, and interrupted request abort', async () => {
  // 1. Streaming self-correction on malformed tool arguments JSON + maxToolSteps cap
  let turn = 0;
  mockHandler = (req, res) => {
    turn += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });

    if (turn === 1) {
      // Emit malformed JSON arguments string for a tool call
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [{ index: 0, id: 'call_bad_json', type: 'function', function: { name: 'get_employee_stats', arguments: '{invalid-json' } }]
              }
            }
          ]
        })}\n\n`
      );
      res.write('data: [DONE]\n\n');
      return res.end();
    }

    if (turn === 2) {
      // Verify error JSON was fed back cleanly to LLM
      const toolMsgs = req.body.messages.filter((m) => m.role === 'tool');
      assert.equal(toolMsgs.length, 1);
      const errPayload = JSON.parse(toolMsgs[0].content);
      assert.equal(errPayload.status, 'error');
      assert.match(errPayload.message, /Invalid JSON/i);

      // Recover cleanly with valid tool call
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [{ index: 0, id: 'call_ok_stats', type: 'function', function: { name: 'get_employee_stats', arguments: '{}' } }]
              }
            }
          ]
        })}\n\n`
      );
      res.write('data: [DONE]\n\n');
      return res.end();
    }

    // Turn 3 finishes with streamed text
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Recovered stats verified.' } }] })}\n\n`);
    res.write('data: [DONE]\n\n');
    return res.end();
  };

  const sseRes = await fetch(`${appBaseUrl}/ai/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ message: 'Please verify workforce distribution carefully.' })
  });
  assert.equal(sseRes.status, 200);
  const sseBody = await sseRes.text();
  assert.equal(turn, 3);
  assert.ok(sseBody.includes('Recovered stats verified.'));

  // 2. Configurable AI_MAX_TOOL_STEPS stops infinite tool loop cleanly
  const prevMaxSteps = process.env.AI_MAX_TOOL_STEPS;
  process.env.AI_MAX_TOOL_STEPS = '2';
  let loopCalls = 0;
  mockHandler = (_req, res) => {
    loopCalls += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: `loop_${loopCalls}`, type: 'function', function: { name: 'get_employee_stats', arguments: '{}' } }]
            }
          }
        ]
      })
    );
  };
  try {
    const capRes = await apiReq('POST', '/ai/chat', {
      token: adminToken,
      body: { message: 'Keep inspecting workforce counts until stopped.' }
    });
    assert.equal(capRes.status, 200);
    assert.equal(loopCalls, 2, 'Loop halts strictly at configured AI_MAX_TOOL_STEPS=2');
    assert.match(capRes.json.data.message.content, /Workforce Statistics/i);
  } finally {
    process.env.AI_MAX_TOOL_STEPS = prevMaxSteps;
  }

  // 3. Configurable AI_TOOL_TIMEOUT_MS triggers 504 on hanging tool
  actionRegistry.registerTool({
    name: 'test_hanging_tool',
    module: 'diagnostics',
    label: 'Test Hanging Tool',
    description: 'Simulates slow tool.',
    allowedRoles: ['admin'],
    kind: 'query',
    requiresConfirmation: false,
    timeoutMs: 60,
    async execute() {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return { message: 'too late' };
    }
  });
  await assert.rejects(
    () => actionRegistry.executeStep({ toolName: 'test_hanging_tool', args: {} }, { user: { id: '1', name: 'Arjun', role: 'admin' } }),
    (err) => err.statusCode === 504 && err.code === 'EXECUTION_TIMEOUT'
  );

  // 4. Interrupted request (AbortController aborted mid-request) rejects with 499 ABORTED without retrying
  let abortCalls = 0;
  const controller = new AbortController();
  mockHandler = (_req, _res) => {
    abortCalls += 1;
    setTimeout(() => controller.abort(new Error('User interrupted stream')), 40);
  };
  await assert.rejects(
    () =>
      chatOrchestrator.processChat(
        { message: 'Analyze company bottlenecks slowly.' },
        { id: '1', name: 'Arjun', role: 'admin' },
        { signal: controller.signal }
      ),
    (err) => err.code === 'ABORTED' || err.statusCode === 499
  );
  assert.equal(abortCalls, 1, 'Aborted requests do not retry');

  // 5. Partial failure in multi-step workflow preserves Step 1 and marks partialFailure
  let failStepCounter = 0;
  actionRegistry.registerTool({
    name: 'test_p2_step_ok',
    module: 'diagnostics',
    label: 'Step OK',
    allowedRoles: ['admin'],
    kind: 'mutation',
    requiresConfirmation: true,
    async execute() {
      failStepCounter += 1;
      return { recordType: 'task', recordId: 'p2-ok-1', message: 'Step 1 succeeded' };
    }
  });
  actionRegistry.registerTool({
    name: 'test_p2_step_fail',
    module: 'diagnostics',
    label: 'Step Fail',
    allowedRoles: ['admin'],
    kind: 'mutation',
    requiresConfirmation: true,
    async execute() {
      const err = new Error('Simulated downstream validation failure');
      err.statusCode = 400;
      throw err;
    }
  });
  const partialRes = await actionRegistry.executeConfirmedPendingAction(
    actionRegistry.buildPendingAction([
      { toolName: 'test_p2_step_ok', actionLabel: 'Step OK', summary: 'Run step 1', args: {} },
      { toolName: 'test_p2_step_fail', actionLabel: 'Step Fail', summary: 'Run step 2', args: {} }
    ]),
    { id: '1', name: 'Arjun', role: 'admin' }
  );
  assert.equal(partialRes.partialFailure, true);
  assert.equal(failStepCounter, 1);
  assert.equal(partialRes.stepResults[0].status, 'succeeded');
  assert.equal(partialRes.stepResults[1].status, 'failed');
});

test('Gemini and Ollama providers support function-calling compatibility alongside OpenAI', async () => {
  // Verify Ollama tool calling & tool result formatting
  const prevProvider = process.env.AI_PROVIDER;
  const prevOllamaUrl = process.env.OLLAMA_BASE_URL;
  const prevOllamaModel = process.env.OLLAMA_MODEL;
  process.env.AI_PROVIDER = 'ollama';
  process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${mockLLMServer.address().port}`;
  process.env.OLLAMA_MODEL = 'llama3.1';

  try {
    mockHandler = (req, res) => {
      assert.equal(req.url, '/api/chat');
      assert.ok(Array.isArray(req.body.tools) && req.body.tools.length === 1);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'ol_1', function: { name: 'get_employee_stats', arguments: { scope: 'all' } } }]
          }
        })
      );
    };

    const olRes = await aiProvider.generate({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'stats' }],
      tools: [{ name: 'get_employee_stats', description: 'stats', parameters: { type: 'object', properties: {} } }]
    });
    assert.equal(olRes.provider, 'ollama');
    assert.equal(olRes.toolCalls.length, 1);
    assert.equal(olRes.toolCalls[0].function.name, 'get_employee_stats');

    // Verify Gemini functionDeclarations & functionCall parsing without network
    process.env.AI_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'gemini-test-key';
    const origFetch = global.fetch;
    global.fetch = async (url, init) => {
      assert.ok(String(url).includes('generativelanguage.googleapis.com'));
      const reqPayload = JSON.parse(init.body);
      assert.ok(Array.isArray(reqPayload.tools?.[0]?.functionDeclarations));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  { functionCall: { name: 'check_meeting_availability', args: { date: '2026-12-23' } } }
                ]
              }
            }
          ]
        })
      };
    };
    try {
      const gemRes = await aiProvider.generate({
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'check availability' }],
        tools: [{ name: 'check_meeting_availability', description: 'avail', parameters: { type: 'object', properties: {} } }]
      });
      assert.equal(gemRes.provider, 'gemini');
      assert.equal(gemRes.toolCalls.length, 1);
      assert.equal(gemRes.toolCalls[0].function.name, 'check_meeting_availability');
    } finally {
      global.fetch = origFetch;
      delete process.env.GEMINI_API_KEY;
    }
  } finally {
    process.env.AI_PROVIDER = prevProvider;
    process.env.OLLAMA_BASE_URL = prevOllamaUrl;
    if (prevOllamaModel === undefined) delete process.env.OLLAMA_MODEL;
    else process.env.OLLAMA_MODEL = prevOllamaModel;
  }
});
