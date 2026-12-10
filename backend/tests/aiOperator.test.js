const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-operator-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDataDir;
process.env.AI_PROVIDER = 'local-engine';

const googleCalendarService = require('../services/googleCalendarService');
const origGoogleMethods = {
  getConnectionStatus: googleCalendarService.getConnectionStatus,
  createOrSyncEvent: googleCalendarService.createOrSyncEvent,
  updateCalendarEvent: googleCalendarService.updateCalendarEvent,
  deleteCalendarEvent: googleCalendarService.deleteCalendarEvent
};

googleCalendarService.getConnectionStatus = async (userId) => ({
  configured: true,
  connected: true,
  connectedUserId: String(userId),
  calendarId: 'primary',
  defaultTimeZone: 'Asia/Kolkata'
});
googleCalendarService.createOrSyncEvent = async (_uid, mtg) => ({
  googleEventId: `g-op-${mtg.id}`,
  googleCalendarId: 'primary',
  googleCalendarHtmlLink: `https://calendar.google.com/event?eid=${mtg.id}`,
  meetingLink: `https://meet.google.com/opr-meet-${mtg.id}`,
  googleConferenceId: `opr-meet-${mtg.id}`,
  conferenceRequestId: mtg.conferenceRequestId || `conf-${mtg.id}`,
  meetStatus: 'ready',
  meetWarning: null,
  syncStatus: 'SYNCED',
  syncError: null,
  lastSyncedAt: new Date().toISOString()
});
googleCalendarService.updateCalendarEvent = async (_uid, mtg) => ({
  googleEventId: mtg.googleEventId || `g-op-${mtg.id}`,
  googleCalendarId: 'primary',
  googleCalendarHtmlLink: `https://calendar.google.com/event?eid=${mtg.id}`,
  meetingLink: mtg.meetingLink || `https://meet.google.com/opr-meet-${mtg.id}`,
  googleConferenceId: `opr-meet-${mtg.id}`,
  conferenceRequestId: mtg.conferenceRequestId || `conf-${mtg.id}`,
  meetStatus: 'ready',
  meetWarning: null,
  syncStatus: 'SYNCED',
  syncError: null,
  lastSyncedAt: new Date().toISOString()
});
googleCalendarService.deleteCalendarEvent = async () => ({ deleted: true });

const seedData = require('../seedDatabase');
const app = require('../server');
const aiToolService = require('../services/ai/aiToolService');
const conversationService = require('../services/ai/conversationService');

let server;
let baseUrl;
let adminToken;
let managerToken;
let employeeToken;

async function apiReq(method, route, { token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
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
  return { status: res.status, json };
}

async function login(email, password) {
  const res = await apiReq('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200);
  return res.json.data.accessToken;
}

test.before(async () => {
  await seedData({ dataDir: tempDataDir });
  await new Promise((resolve) => {
    server = app.listen(Number(process.env.TEST_PORT) || 5215, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api`;

  adminToken = await login('arjun.rao@nexoratech.in', 'Nexora@123');
  managerToken = await login('rohan.iyer@nexoratech.in', 'Nexora@123');
  employeeToken = await login('ananya.menon@nexoratech.in', 'Nexora@123');
});

test.after(async () => {
  Object.assign(googleCalendarService, origGoogleMethods);
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('Tool registry catalog enforces role visibility and supports dynamic plugin registration', async () => {
  const [adminTools, mgrTools, empTools] = await Promise.all([
    apiReq('GET', '/ai/tools', { token: adminToken }),
    apiReq('GET', '/ai/tools', { token: managerToken }),
    apiReq('GET', '/ai/tools', { token: employeeToken })
  ]);

  assert.equal(adminTools.status, 200);
  assert.equal(mgrTools.status, 200);
  assert.equal(empTools.status, 200);
  assert.ok(adminTools.json.data.count > mgrTools.json.data.count, 'Admin has admin-only tools');
  assert.ok(mgrTools.json.data.count > empTools.json.data.count, 'Manager has management tools');
  assert.ok(!empTools.json.data.tools.some((t) => t.name === 'deactivate_employee'));
  assert.ok(!mgrTools.json.data.tools.some((t) => t.name === 'list_audit_logs'));

  // Register an extensible custom tool without modifying orchestrator
  aiToolService.registerTool({
    name: 'custom_ping_check',
    module: 'diagnostics',
    label: 'Diagnostics Ping',
    description: 'Custom dynamically registered operator tool',
    allowedRoles: ['admin'],
    kind: 'query',
    requiresConfirmation: false,
    async execute({ args }) {
      return {
        recordType: 'diagnostics',
        route: '/dashboard',
        message: `Pong: ${args.target || 'ok'}`
      };
    }
  });

  const refreshed = await apiReq('GET', '/ai/tools', { token: adminToken });
  assert.ok(refreshed.json.data.tools.some((t) => t.name === 'custom_ping_check'));
});

test('Navigation commands emit clientEffect and enforce role route restrictions', async () => {
  const navOk = await apiReq('POST', '/ai/chat', {
    token: employeeToken,
    body: { message: 'Open the Priority Queue' }
  });
  assert.equal(navOk.status, 200);
  assert.deepEqual(navOk.json.data.message.clientEffect, {
    type: 'navigate',
    path: '/priority-queue',
    label: 'AI Priority Queue'
  });

  // Employee cannot navigate to Admin-only Audit Logs
  const navDenied = await apiReq('POST', '/ai/chat', {
    token: employeeToken,
    body: { message: 'Navigate to audit logs' }
  });
  assert.equal(navDenied.status, 200);
  assert.ok(!navDenied.json.data.message.clientEffect);
  assert.equal(navDenied.json.data.message.intent, 'rbac_boundary');
  assert.match(navDenied.json.data.message.content, /does not have authorization/i);
});

test('Conversational slot-filling clarification onboards employee, updates status, and enforces admin offboarding', async () => {
  // Turn 1: incomplete spoken command
  const turn1 = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Add a new employee named Priya Sharma' }
  });
  assert.equal(turn1.status, 200);
  assert.equal(turn1.json.data.message.needsClarification, true);
  const convId = turn1.json.data.conversation.id;

  // Turn 2: user supplies missing fields in plain follow-up
  const turn2 = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: {
      conversationId: convId,
      message: 'priya.sharma@nexoratech.in, Engineering, Backend Engineer'
    }
  });
  assert.equal(turn2.status, 200);
  const pending = turn2.json.data.message.pendingAction;
  assert.ok(pending, `Expected pendingAction after slot fill, got: ${turn2.json.data.message.content}`);
  assert.equal(pending.toolName, 'create_employee');
  assert.equal(pending.args.email, 'priya.sharma@nexoratech.in');
  assert.equal(pending.args.department, 'Engineering');

  const confirmCreate = await apiReq('POST', '/ai/actions/confirm', {
    token: adminToken,
    body: { conversationId: convId, confirmationId: pending.confirmationId, decision: 'confirm' }
  });
  assert.equal(confirmCreate.status, 200);
  const createdEmp = confirmCreate.json.data.result.record;
  assert.equal(createdEmp.name, 'Priya Sharma');

  // Manager cannot deactivate employees (Admin-only destructive action)
  const mgrDeact = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: { message: 'Deactivate employee Priya Sharma' }
  });
  assert.equal(mgrDeact.status, 200);
  assert.ok(!mgrDeact.json.data.message.pendingAction);
  assert.equal(mgrDeact.json.data.message.intent, 'rbac_boundary');

  // Admin can deactivate with destructive confirmation
  const adminDeact = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Deactivate employee Priya Sharma' }
  });
  assert.equal(adminDeact.status, 200);
  assert.equal(adminDeact.json.data.message.pendingAction.toolName, 'deactivate_employee');
  assert.equal(adminDeact.json.data.message.pendingAction.riskLevel, 'destructive');

  const confirmDeact = await apiReq('POST', '/ai/actions/confirm', {
    token: adminToken,
    body: {
      conversationId: adminDeact.json.data.conversation.id,
      confirmationId: adminDeact.json.data.message.pendingAction.confirmationId,
      decision: 'confirm'
    }
  });
  assert.equal(confirmDeact.status, 200);
  assert.equal(confirmDeact.json.data.result.record.status, 'inactive');
});

test('Incidents, announcements, compliance acknowledgment, teams, interviews, meetings, and notifications', async () => {
  // 1. Report Incident (Manager)
  const incProp = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: { message: 'Report a high severity incident: Redis cluster failover latency in Engineering' }
  });
  assert.equal(incProp.status, 200);
  assert.equal(incProp.json.data.message.pendingAction.toolName, 'create_incident');
  const incConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: managerToken,
    body: {
      conversationId: incProp.json.data.conversation.id,
      confirmationId: incProp.json.data.message.pendingAction.confirmationId
    }
  });
  assert.equal(incConfirm.status, 200);
  const incidentId = incConfirm.json.data.result.recordId;
  assert.equal(incConfirm.json.data.result.record.type, 'INCIDENT_REPORT');

  // 2. Employee acknowledges incident & marks notifications read
  const ackProp = await apiReq('POST', '/ai/chat', {
    token: employeeToken,
    body: { message: `Acknowledge incident #${incidentId}` }
  });
  assert.equal(ackProp.status, 200);
  const ackConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: employeeToken,
    body: {
      conversationId: ackProp.json.data.conversation.id,
      confirmationId: ackProp.json.data.message.pendingAction.confirmationId
    }
  });
  assert.equal(ackConfirm.status, 200);
  assert.equal(ackConfirm.json.data.result.record.acknowledged, true);

  const readNotifs = await apiReq('POST', '/ai/chat', {
    token: employeeToken,
    body: { message: 'Mark all my notifications as read' }
  });
  assert.equal(readNotifs.status, 200);
  assert.match(readNotifs.json.data.message.content, /Marked \*\*\d+\*\* unread notification/i);

  // 3. Manager resolves incident & broadcasts announcement
  const resProp = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: { message: `Resolve incident #${incidentId}` }
  });
  const resConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: managerToken,
    body: {
      conversationId: resProp.json.data.conversation.id,
      confirmationId: resProp.json.data.message.pendingAction.confirmationId
    }
  });
  assert.equal(resConfirm.status, 200);
  assert.equal(resConfirm.json.data.result.record.status, 'resolved');

  const annProp = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: { message: 'Broadcast an announcement: Staging deployment freeze tonight at 22:00 IST' }
  });
  assert.equal(annProp.json.data.message.pendingAction.toolName, 'create_announcement');
  const annConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: managerToken,
    body: {
      conversationId: annProp.json.data.conversation.id,
      confirmationId: annProp.json.data.message.pendingAction.confirmationId
    }
  });
  assert.equal(annConfirm.status, 200);
  assert.equal(annConfirm.json.data.result.record.type, 'INTERNAL_ANNOUNCEMENT');

  // 4. Employee acknowledges compliance policy #1
  const polProp = await apiReq('POST', '/ai/chat', {
    token: employeeToken,
    body: { message: 'Acknowledge compliance policy #1' }
  });
  assert.equal(polProp.status, 200);
  assert.equal(polProp.json.data.message.pendingAction.toolName, 'acknowledge_policy');
  const polConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: employeeToken,
    body: {
      conversationId: polProp.json.data.conversation.id,
      confirmationId: polProp.json.data.message.pendingAction.confirmationId
    }
  });
  assert.equal(polConfirm.status, 200);
  assert.ok(polConfirm.json.data.result.record.acknowledgedBy.includes('3'));

  // 5. Create team & schedule interview
  const teamProp = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: { message: 'Create a team called "OAuth Tiger Team" with Ananya Menon and Kabir Sethi' }
  });
  assert.equal(teamProp.json.data.message.pendingAction.toolName, 'create_team');
  const teamConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: managerToken,
    body: {
      conversationId: teamProp.json.data.conversation.id,
      confirmationId: teamProp.json.data.message.pendingAction.confirmationId
    }
  });
  assert.equal(teamConfirm.status, 200);
  assert.equal(teamConfirm.json.data.result.record.members.length, 2);

  const intProp = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: {
      message: 'Schedule an interview with Meera Krishnan meera.k@example.org for Senior Backend Engineer in Engineering tomorrow at 11:30'
    }
  });
  assert.equal(intProp.json.data.message.pendingAction.toolName, 'schedule_interview');
  const intConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: managerToken,
    body: {
      conversationId: intProp.json.data.conversation.id,
      confirmationId: intProp.json.data.message.pendingAction.confirmationId
    }
  });
  assert.equal(intConfirm.status, 200);
  assert.ok(intConfirm.json.data.result.record.aiScore >= 50);

  // 6. Reschedule meeting #4 with Google Calendar sync
  const reschedProp = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: { message: 'Reschedule meeting #4 to tomorrow at 16:00' }
  });
  assert.equal(reschedProp.json.data.message.pendingAction.toolName, 'reschedule_meeting');
  const reschedConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: managerToken,
    body: {
      conversationId: reschedProp.json.data.conversation.id,
      confirmationId: reschedProp.json.data.message.pendingAction.confirmationId
    }
  });
  assert.equal(reschedConfirm.status, 200);
  assert.equal(reschedConfirm.json.data.result.record.startTime, '16:00');
});

test('Multi-step workflows execute sequentially, log audit entries, and report partial failures accurately', async () => {
  const beforeTasks = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'tasks.json'), 'utf8')).length;
  const beforeMeetings = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'meetings.json'), 'utf8')).length;

  const multiProp = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: {
      message:
        'Create a high priority task for Ananya Menon to validate Redis failover by Friday and then schedule a meeting with Ananya Menon tomorrow at 11:00 to review Redis failover'
    }
  });

  assert.equal(multiProp.status, 200);
  const pending = multiProp.json.data.message.pendingAction;
  assert.ok(pending);
  assert.equal(pending.isMultiStep, true);
  assert.equal(pending.steps.length, 2);
  assert.equal(pending.steps[0].toolName, 'create_task');
  assert.equal(pending.steps[1].toolName, 'schedule_meeting');

  const multiConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: managerToken,
    body: {
      conversationId: multiProp.json.data.conversation.id,
      confirmationId: pending.confirmationId,
      decision: 'confirm'
    }
  });

  assert.equal(multiConfirm.status, 200);
  assert.equal(multiConfirm.json.data.result.isMultiStep, true);
  assert.equal(multiConfirm.json.data.result.partialFailure, false);
  assert.equal(multiConfirm.json.data.result.stepResults.length, 2);

  const afterTasks = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'tasks.json'), 'utf8')).length;
  const afterMeetings = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'meetings.json'), 'utf8')).length;
  assert.equal(afterTasks, beforeTasks + 1);
  assert.equal(afterMeetings, beforeMeetings + 1);

  // Verify audit logs recorded AI_OPERATOR_ACTION_EXECUTED
  const auditLogs = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'auditLogs.json'), 'utf8'));
  assert.ok(auditLogs.some((l) => l.action === 'AI_OPERATOR_ACTION_EXECUTED' && l.details?.toolName === 'create_task'));
  assert.ok(auditLogs.some((l) => l.action === 'AI_OPERATOR_ACTION_EXECUTED' && l.details?.toolName === 'schedule_meeting'));

  // Partial completion scenario: step 1 succeeds, step 2 references a non-existent task ID
  const conv = await conversationService.createConversation('2', 'Partial Failure Workflow');
  const partialPending = aiToolService.registry.buildPendingAction([
    {
      stepId: 's1',
      toolName: 'create_alert',
      module: 'alerts',
      actionLabel: 'Create Operational Alert',
      summary: 'Step 1 valid alert',
      args: { type: 'OPS_ALERT', title: 'Step 1 Alert', message: 'Valid step 1', severity: 'low', department: 'Engineering' }
    },
    {
      stepId: 's2',
      toolName: 'update_task_status',
      module: 'tasks',
      actionLabel: 'Update Task Status',
      summary: 'Step 2 missing task',
      args: { taskId: '999999', status: 'completed' }
    }
  ]);
  await conversationService.setPendingAction(conv.id, '2', partialPending);

  const partialConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: managerToken,
    body: { conversationId: conv.id, confirmationId: partialPending.confirmationId, decision: 'confirm' }
  });
  assert.equal(partialConfirm.status, 200);
  assert.equal(partialConfirm.json.data.result.partialFailure, true);
  assert.equal(partialConfirm.json.data.result.stepResults[0].status, 'succeeded');
  assert.equal(partialConfirm.json.data.result.stepResults[1].status, 'failed');
  assert.equal(partialConfirm.json.data.conversation.pendingAction.status, 'partially_completed');
});
