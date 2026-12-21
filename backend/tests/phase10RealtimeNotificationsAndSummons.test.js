const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('../../frontend/node_modules/socket.io-client');

// Isolated temp data directory for clean test execution
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase10-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_phase10_enterprise_key_32chars';

const seedDatabase = require('../seedDatabase');
const app = require('../server');
const realtimeService = require('../services/realtimeService');
const notificationService = require('../services/notificationService');
const summonService = require('../services/summonService');
const reminderService = require('../services/reminderService');
const meetingReminderService = require('../services/meetingReminderService');
const taskService = require('../services/taskService');
const meetingService = require('../services/meetingService');
const dbService = require('../utils/dbService');
const { detectClauseTool } = require('../services/ai/operatorPlanner');

let server;
let baseUrl;
let adminToken;
let managerToken;
let employeeToken;
let outOfScopeEmployee;
let scopedEmployee;
let adminUser;
let managerUser;

async function apiRequest(method, urlPath, token, body = null) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const json = await res.json();
  return { status: res.status, json };
}

test.before(async () => {
  await seedDatabase();
  server = http.createServer(app);
  realtimeService.init(server, { isOriginAllowed: () => true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const login = async (email, password) => {
    const res = await apiRequest('POST', '/api/auth/login', null, { email, password });
    assert.equal(res.status, 200);
    return res.json.data;
  };

  const adminLogin = await login('arjun.rao@nexoratech.in', 'Nexora@123');
  adminToken = adminLogin.accessToken || adminLogin.token;
  adminUser = adminLogin.user;

  const mgrLogin = await login('rohan.iyer@nexoratech.in', 'Nexora@123');
  managerToken = mgrLogin.accessToken || mgrLogin.token;
  managerUser = mgrLogin.user;

  const empLogin = await login('ananya.menon@nexoratech.in', 'Nexora@123');
  employeeToken = empLogin.accessToken || empLogin.token;
  scopedEmployee = empLogin.user;

  // Find an employee outside Rohan Iyer's Engineering scope (e.g. HR/Finance/Marketing)
  const allEmps = await dbService.findAll('employees');
  outOfScopeEmployee = allEmps.find(
    (e) => e.department && !['Engineering', 'Development'].includes(e.department) && String(e.userId) !== String(managerUser.id)
  );
});

test.after(async () => {
  if (realtimeService.io) {
    realtimeService.io.close();
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const sock = ioClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false
    });
    sock.on('connect', () => resolve(sock));
    sock.on('connect_error', reject);
  });
}

test('Real-time Employee Summon: instant pop-up, ack, manager status update, and offline reconnect recovery', async () => {
  const mgrSocket = await connectSocket(managerToken);
  const empSocket = await connectSocket(employeeToken);

  // Wait for presence:connected
  await new Promise((r) => setTimeout(r, 100));

  const incomingPromise = new Promise((resolve) => {
    empSocket.once('summon:incoming', resolve);
  });

  // 1-2. Manager sends summon -> Employee receives instant Socket.IO pop-up
  const createRes = await apiRequest('POST', '/api/summons', managerToken, {
    recipientId: scopedEmployee.id,
    message: 'Please meet me in my office immediately.',
    priority: 'high'
  });
  assert.equal(createRes.status, 201);
  const summon = createRes.json.data.summon;
  assert.equal(summon.status, 'delivered');

  const received = await incomingPromise;
  assert.equal(received.id, summon.id);
  assert.equal(received.message, 'Please meet me in my office immediately.');

  // 3-4. Employee acknowledges -> Manager receives immediate summon:status_update
  const mgrUpdatePromise = new Promise((resolve) => {
    mgrSocket.once('summon:status_update', resolve);
  });

  const ackRes = await apiRequest('PUT', `/api/summons/${summon.id}/respond`, employeeToken, {
    status: 'on_my_way',
    note: 'Heading over now'
  });
  assert.equal(ackRes.status, 200);
  assert.equal(ackRes.json.data.summon.status, 'on_my_way');

  const mgrUpdate = await mgrUpdatePromise;
  assert.equal(mgrUpdate.id, summon.id);
  assert.equal(mgrUpdate.status, 'on_my_way');
  assert.ok(mgrUpdate.responseTimeSeconds >= 1);

  // 5-6. Offline summon -> Employee reconnects and receives pending notification & summon
  empSocket.disconnect();
  await new Promise((r) => setTimeout(r, 100));

  const offlineRes = await apiRequest('POST', '/api/summons', managerToken, {
    recipientId: scopedEmployee.id,
    message: 'Urgent offline summon test',
    priority: 'critical'
  });
  assert.equal(offlineRes.status, 201);
  assert.equal(offlineRes.json.data.summon.status, 'sending');

  const empSocket2 = ioClient(baseUrl, {
    auth: { token: employeeToken },
    transports: ['websocket'],
    reconnection: false
  });
  const missedPromise = new Promise((resolve) => {
    empSocket2.once('summons:pending', resolve);
  });
  await new Promise((resolve) => empSocket2.on('connect', resolve));
  const pendingPayload = await missedPromise;
  assert.ok(pendingPayload.summons.some((s) => s.id === offlineRes.json.data.summon.id));

  empSocket2.disconnect();
  mgrSocket.disconnect();
});

test('RBAC & Scope Enforcement: unauthorized employee and out-of-scope manager cannot summon', async () => {
  // 15. Employee attempts to summon -> 403
  const empAttempt = await apiRequest('POST', '/api/summons', employeeToken, {
    recipientId: managerUser.id,
    message: 'Test'
  });
  assert.equal(empAttempt.status, 403);

  // 16. Manager attempts to summon out-of-scope employee -> 403
  if (outOfScopeEmployee) {
    const mgrAttempt = await apiRequest('POST', '/api/summons', managerToken, {
      recipientId: outOfScopeEmployee.userId,
      message: 'Out of scope test'
    });
    assert.equal(mgrAttempt.status, 403);
  }
});

test('Task, Meeting, Starting-Now, Duplicate Prevention, Critical Ack, Smart Reminders & AI Intent', async () => {
  // 14. Duplicate notification prevention
  const n1 = await notificationService.createNotification(scopedEmployee.id, {
    title: 'Dedup Test',
    message: 'First',
    idempotencyKey: 'dedup:test:1'
  });
  const n2 = await notificationService.createNotification(scopedEmployee.id, {
    title: 'Dedup Test',
    message: 'Duplicate',
    idempotencyKey: 'dedup:test:1'
  });
  assert.equal(n1.id, n2.id);

  // 17. Critical notification requires acknowledgement until acknowledged
  const crit = await notificationService.createNotification(scopedEmployee.id, {
    title: 'Critical DB Outage',
    message: 'Immediate action required',
    priority: 'critical',
    category: 'alert'
  });
  assert.equal(crit.requiresAcknowledgement, true);
  assert.equal(crit.acknowledged, false);
  const acked = await notificationService.acknowledgeNotification(crit.id, scopedEmployee.id, 'acknowledged');
  assert.equal(acked.acknowledged, true);
  assert.equal(acked.deliveryStatus, 'acknowledged');

  // 7. Task assignment notification
  const task = await taskService.createTask(
    {
      title: 'Database Migration',
      description: 'Migrate prod schema',
      assignedTo: scopedEmployee.id,
      priority: 'high',
      deadline: new Date(Date.now() + 86400000).toISOString()
    },
    managerUser.id
  );
  const empNotifs = await notificationService.getNotifications(scopedEmployee.id);
  const taskNotif = empNotifs.find((n) => n.metadata?.taskId === String(task.id));
  assert.ok(taskNotif);
  assert.ok(taskNotif.actionUrl.includes(`/tasks?taskId=${task.id}`));

  // 8-11. Meeting creation, 5-min reminder, and Starting-Now notification with Meet link
  const now = new Date();
  const in5Min = new Date(now.getTime() + 4.5 * 60 * 1000);
  const pad2 = (n) => String(n).padStart(2, '0');
  const dateStr = `${in5Min.getFullYear()}-${pad2(in5Min.getMonth() + 1)}-${pad2(in5Min.getDate())}`;
  const startTimeStr = in5Min.toTimeString().slice(0, 5);
  const endTimeStr = new Date(in5Min.getTime() + 30 * 60 * 1000).toTimeString().slice(0, 5);

  const meetingRec = await dbService.create('meetings', {
    title: 'Project Review Meeting',
    date: dateStr,
    startTime: startTimeStr,
    endTime: endTimeStr,
    organizer: managerUser.id,
    participants: [scopedEmployee.id],
    status: 'scheduled',
    meetingLink: 'https://meet.google.com/abc-defg-hij',
    reminders: [1440, 60, 15, 5],
    sentReminders: []
  });

  // Trigger 5-min reminder
  await meetingReminderService.processDueReminders(now);
  const after5m = await notificationService.getNotifications(scopedEmployee.id);
  assert.ok(after5m.some((n) => n.metadata?.meetingId === String(meetingRec.id) && n.metadata?.minutesBefore === 5));

  // Trigger Starting Now
  await meetingReminderService.processDueReminders(in5Min);
  const afterStart = await notificationService.getNotifications(scopedEmployee.id);
  const startNotif = afterStart.find(
    (n) => n.metadata?.meetingId === String(meetingRec.id) && n.metadata?.startingNow === true
  );
  assert.ok(startNotif);
  assert.equal(startNotif.metadata.meetingLink, 'https://meet.google.com/abc-defg-hij');

  // 12. Web Push VAPID public key endpoint
  const vapidRes = await apiRequest('GET', '/api/push/vapid-public-key', employeeToken);
  assert.equal(vapidRes.status, 200);
  assert.ok(vapidRes.json.data.publicKey);

  // 19. Durable Smart Reminder persistence & execution
  const rem = await reminderService.createReminder({
    actor: managerUser,
    title: 'Check Migration Ack',
    message: 'Rahul has not acknowledged the task',
    recipientIds: [managerUser.id],
    triggerAt: new Date(Date.now() - 1000).toISOString()
  });
  await reminderService.processDueReminders(new Date());
  const allRems = await dbService.findAll('reminders');
  const executedRem = allRems.find((r) => r.id === rem.id);
  assert.equal(executedRem.status, 'completed');

  // 20. AI natural-language / voice command routing & disambiguation
  assert.equal(detectClauseTool('Call Ananya. I need her in my office immediately.'), 'summon_employee');
  assert.equal(detectClauseTool('Ask all managers to join me in the meeting room.'), 'summon_employee');
  assert.notEqual(detectClauseTool('Schedule a video call with Engineering tomorrow at 3 PM'), 'summon_employee');
  assert.equal(
    detectClauseTool("Remind Rahul if he hasn't acknowledged the assigned task within 30 minutes"),
    'create_smart_reminder'
  );
});
