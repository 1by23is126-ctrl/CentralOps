const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('../../frontend/node_modules/socket.io-client');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase14-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_phase14_enterprise_key_32chars';

const seedDatabase = require('../seedDatabase');
const app = require('../server');
process.env.AI_PROVIDER = 'local';
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
const realtimeService = require('../services/realtimeService');
const chatOrchestrator = require('../services/ai/chatOrchestrator');
const summonService = require('../services/summonService');
const dbService = require('../utils/dbService');
const { detectClauseTool } = require('../services/ai/operatorPlanner');

let server;
let baseUrl;
let adminUser;
let managerUser;
let employeeUser;
let adminToken;
let employeeToken;
let scopedEmployee;
let outOfScopeEmployee;

async function login(email, password) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const json = await res.json();
  return json.data;
}

test.before(async () => {
  await seedDatabase();
  server = http.createServer(app);
  realtimeService.init(server, { isOriginAllowed: () => true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const adminLogin = await login('arjun.rao@nexoratech.in', 'Nexora@123');
  adminToken = adminLogin.accessToken || adminLogin.token;
  adminUser = adminLogin.user;

  const mgrLogin = await login('rohan.iyer@nexoratech.in', 'Nexora@123');
  managerUser = mgrLogin.user;

  const empLogin = await login('ananya.menon@nexoratech.in', 'Nexora@123');
  employeeToken = empLogin.accessToken || empLogin.token;
  employeeUser = empLogin.user;

  const employees = await dbService.findAll('employees');
  scopedEmployee = employees.find((e) => e.email === 'ananya.menon@nexoratech.in');
  outOfScopeEmployee = employees.find((e) => e.department !== managerUser.department && e.userId !== adminUser.id);
});

test.after(async () => {
  if (realtimeService.io) {
    realtimeService.io.close();
  }
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1-3, 8-11: Voice-controlled individual summon, location, real-time delivery, follow-up status/update/cancel', async () => {
  const socket = ioClient(baseUrl, {
    auth: { token: employeeToken },
    transports: ['websocket']
  });

  const incomingEvents = [];
  socket.on('summon:incoming', (payload) => incomingEvents.push(payload));
  await new Promise((resolve) => socket.on('connect', resolve));
  try {

  // 1. Natural spoken summon with wake word, location, and arrival time
  const res1 = await chatOrchestrator.processChat(
    { message: `CentralOps, ask ${scopedEmployee.name.split(' ')[0]} to meet me in Conference Room A in 15 minutes.` },
    adminUser
  );
  assert.ok(res1.conversation?.id, 'Conversation should be created');
  assert.match(res1.message.content, /verified and dispatched|dispatched/i);

  const convId = res1.conversation.id;
  const summonsAfter1 = await dbService.findAll('summons');
  const created = summonsAfter1.find((s) => String(s.recipientId) === String(scopedEmployee.userId));
  assert.ok(created, 'Persistent summon record must exist');
  assert.equal(created.location, 'Conference Room A');
  assert.equal(created.requestedArrival, 'in 15 minutes');
  assert.ok(created.notificationId, 'Linked notificationId must exist');

  const persistedNotif = await dbService.findById('notifications', String(created.notificationId));
  assert.ok(persistedNotif, 'Notification record must be persisted in database');

  // Wait briefly for socket event
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(incomingEvents.some((e) => e.id === created.id), 'Employee must receive real-time summon:incoming');

  // 11a. Conversational follow-up: update location ("Actually, ask her to come to Conference Room B.")
  const resUpdate = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Actually, ask her to come to Conference Room B.' },
    adminUser
  );
  assert.match(resUpdate.message.content, /Conference Room B/i);
  const updatedSummon = await dbService.findById('summons', created.id);
  assert.equal(updatedSummon.location, 'Conference Room B');

  // 10. Conversational follow-up: check status ("Has she acknowledged?")
  const resStatus = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Has she acknowledged?' },
    adminUser
  );
  assert.match(resStatus.message.content, /delivered|seen|sending/i);

  // 9. Employee responds ("on_my_way") and manager queries status again
  await summonService.respondToSummon(created.id, employeeUser, { status: 'on_my_way' });
  const resStatusAfterAck = await chatOrchestrator.processChat(
    { conversationId: convId, message: `Has ${scopedEmployee.name.split(' ')[0]} acknowledged my summon?` },
    adminUser
  );
  assert.match(resStatusAfterAck.message.content, /on my way/i);

  // 10b. List pending summons
  const resList = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Show me all pending employee summons.' },
    adminUser
  );
  assert.ok(resList.message.content.length > 0);

  // 11b. Create another summon and cancel it via conversational follow-up ("Cancel it.")
  const res2 = await chatOrchestrator.processChat(
    { conversationId: convId, message: `Call ${scopedEmployee.name.split(' ')[0]}. I need her in my office immediately.` },
    adminUser
  );
  assert.match(res2.message.content, /Summon verified and dispatched/i);
  const resCancel = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Cancel it.' },
    adminUser
  );
  assert.match(resCancel.message.content, /Cancelled the summon/i);

  const allSummons = await dbService.findAll('summons');
  const latest = allSummons.sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt))[0];
  assert.equal(latest.status, 'cancelled');
  } finally {
    socket.disconnect();
  }
});

test('4-6: Group summon confirmation, ambiguous name clarification, and STT typo tolerance', async () => {
  // 4. Group summon requires confirmation before dispatch
  const groupRes = await chatOrchestrator.processChat(
    { message: 'Get the entire Engineering team together for an urgent discussion.' },
    adminUser
  );
  assert.equal(groupRes.message.intent, 'operator_action_proposed');
  assert.ok(groupRes.message.pendingAction?.confirmationId, 'Group summon must require confirmation');
  assert.equal(groupRes.message.pendingAction.isBulk, true);

  // Confirming dispatches to the Engineering team
  const confirmed = await chatOrchestrator.confirmPendingAction(
    {
      conversationId: groupRes.conversation.id,
      confirmationId: groupRes.message.pendingAction.confirmationId,
      decision: 'confirm'
    },
    adminUser
  );
  assert.match(confirmed.message.content, /Summon verified and dispatched/i);

  // 6. STT typo tolerance ("Ananyaa" -> "Ananya Menon")
  const typoRes = await chatOrchestrator.processChat(
    { message: 'Summon Ananyaa to my office immediately.' },
    adminUser
  );
  assert.match(typoRes.message.content, /Ananya Menon/i);

  // 5. Ambiguous name clarification: add a second employee named "Ananya" in another department
  await dbService.withCollectionLock('users', async () => {
    const users = (await dbService._readFileRaw('users')) || [];
    users.push({
      id: 'user-dup-ananya',
      name: 'Ananya Verma',
      email: 'ananya.verma@nexoratech.in',
      role: 'employee',
      isActive: true
    });
    await dbService._writeFileRaw('users', users);
  });
  await dbService.withCollectionLock('employees', async () => {
    const emps = (await dbService._readFileRaw('employees')) || [];
    emps.push({
      id: 'emp-dup-ananya',
      userId: 'user-dup-ananya',
      employeeId: 'NX-999',
      name: 'Ananya Verma',
      email: 'ananya.verma@nexoratech.in',
      department: 'Human Resources',
      role: 'employee',
      position: 'HR Specialist'
    });
    await dbService._writeFileRaw('employees', emps);
  });

  const ambigRes = await chatOrchestrator.processChat(
    { message: 'Call Ananya. I need her in my office immediately.' },
    adminUser
  );
  assert.equal(ambigRes.message.intent, 'clarification_needed');
  assert.match(ambigRes.message.content, /Multiple employees match/i);

  // 2. Department context disambiguates ("Ananya from Engineering")
  const deptDisambigRes = await chatOrchestrator.processChat(
    { message: 'CentralOps, get Ananya from Engineering to my office immediately.' },
    adminUser
  );
  assert.match(deptDisambigRes.message.content, /Ananya Menon/i);
});

test('7 & 12: RBAC enforcement for employee & out-of-scope manager, and non-summon "call" distinction', async () => {
  // 7a. Employee role cannot summon
  const empRes = await chatOrchestrator.processChat(
    { message: `Summon ${scopedEmployee.name} to the office.` },
    employeeUser
  );
  assert.match(empRes.message.content, /Access denied|restricted|not authorized|does not have authorization|Permission denied/i);

  // 7b. Out-of-scope manager cannot summon outside their department
  if (outOfScopeEmployee) {
    const mgrOutRes = await chatOrchestrator.processChat(
      { message: `Summon ${outOfScopeEmployee.name} immediately.` },
      managerUser
    );
    assert.match(mgrOutRes.message.content, /could not find|Access denied|authorized scope/i);
  }

  // 12. "Schedule a call with Ananya" must NOT map to summon_employee
  assert.notEqual(
    detectClauseTool('Schedule a call with Ananya tomorrow at 11am', { user: adminUser }),
    'summon_employee'
  );
  assert.equal(
    detectClauseTool('Call Ananya. I need her in my office immediately.', { user: adminUser }),
    'summon_employee'
  );
});
