const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase19-test-'));
const dbFile = path.join(os.tmpdir(), `centralops-phase19-${process.pid}.db`);
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.CENTRALOPS_DB_PATH = dbFile;
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_phase19_enterprise_key_32chars';

require('dotenv').config({ path: path.join(__dirname, '../.env') });
const ORIGINAL_GEMINI_KEY = process.env.GEMINI_API_KEY;
const ORIGINAL_FETCH = globalThis.fetch;

const seedDatabase = require('../seedDatabase');
require('../server');
const dbService = require('../utils/dbService');
const chatOrchestrator = require('../services/ai/chatOrchestrator');
const { actionRegistry } = require('../services/ai/actionRegistry');
const aiToolService = require('../services/ai/aiToolService');
const scopedContextService = require('../services/ai/scopedContextService');
const conversationService = require('../services/ai/conversationService');

let adminUser;
let ananyaUserId;
let vikramUserId;
let kabirUserId;

test.before(async () => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.AI_PROVIDER;

  await seedDatabase();
  const users = await dbService.read('users');
  const emps = await dbService.read('employees');
  adminUser = users.find((u) => u.role === 'admin');
  ananyaUserId = String(emps.find((e) => /ananya/i.test(e.name)).userId);
  vikramUserId = String(emps.find((e) => /kabir/i.test(e.name)).userId);
  kabirUserId = String(emps.find((e) => /aditya/i.test(e.name)).userId);
  assert.ok(adminUser && ananyaUserId && vikramUserId && kabirUserId);
});

test.after(async () => {
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_GEMINI_KEY) process.env.GEMINI_API_KEY = ORIGINAL_GEMINI_KEY;
  dbService.close();
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  for (const s of ['', '-wal', '-shm']) {
    try { fs.rmSync(`${dbFile}${s}`, { force: true }); } catch {}
  }
});

test('1. W8 Recovery (Mocked Gemini incomplete turn 1 -> completeness recovery -> 2 tasks persisted)', async () => {
  process.env.GEMINI_API_KEY = 'mock-phase19-key';
  process.env.AI_PROVIDER = 'gemini';
  let turn = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      turn += 1;
      if (turn === 1) {
        // Simulate Gemini omitting Vikram on turn 1
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ functionCall: { name: 'create_task', args: { title: 'UI polish', assignedTo: ananyaUserId, priority: 'medium', deadline: '2026-12-25' } } }] } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      // Turn 2: Gemini supplies the missing task for Vikram
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ functionCall: { name: 'create_task', args: { title: 'API docs', assignedTo: vikramUserId, priority: 'medium', deadline: '2026-12-25' } } }] } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return ORIGINAL_FETCH(url);
  };

  try {
    const res = await chatOrchestrator.processChat(
      { message: 'Create two tasks for the release. Assign UI polish to Ananya and API docs to Kabir. All should be completed by Friday.' },
      adminUser
    );
    assert.equal(turn, 2, 'Completeness validator must trigger corrective turn 2');
    assert.equal(res.message.intent, 'operator_multistep_proposed');
    assert.equal(res.message.pendingAction.steps.length, 2);

    const exec = await chatOrchestrator.confirmPendingAction(
      { conversationId: res.conversation.id, confirmationId: res.message.pendingAction.confirmationId, decision: 'confirm' },
      adminUser
    );
    assert.match(exec.message.content, /UI polish/i);
    assert.match(exec.message.content, /API docs/i);

    const tasks = await dbService.findAll('tasks');
    assert.ok(tasks.find((t) => t.title === 'UI polish' && String(t.assignedTo) === ananyaUserId));
    assert.ok(tasks.find((t) => t.title === 'API docs' && String(t.assignedTo) === vikramUserId));
  } finally {
    globalThis.fetch = ORIGINAL_FETCH;
    delete process.env.GEMINI_API_KEY;
    delete process.env.AI_PROVIDER;
  }
});

test('2-7. Compound scenarios (3 tasks, 2 tasks same employee, varied priorities/deadlines, task+meeting, 2 updates)', async () => {
  // 2. Three tasks for three employees
  const r3 = await chatOrchestrator.processChat(
    { message: 'Create three tasks for the release. Assign Cache audit to Ananya, Log rotation to Kabir and Query tuning to Aditya by Friday.' },
    adminUser
  );
  assert.equal(r3.message.pendingAction.steps.length, 3);
  await chatOrchestrator.confirmPendingAction(
    { conversationId: r3.conversation.id, confirmationId: r3.message.pendingAction.confirmationId, decision: 'confirm' },
    adminUser
  );

  // 3, 4, 5. Two tasks for one employee with different priorities and deadlines via prepareOperatorPlan
  const data = await scopedContextService.loadScopedWorkspaceData(adminUser);
  const planDiff = await aiToolService.prepareOperatorPlan(
    [
      { toolName: 'create_task', promptText: 'High task', args: { title: 'Phase19 Urgent Auth', assignedTo: ananyaUserId, priority: 'high', deadline: '2026-12-22' } },
      { toolName: 'create_task', promptText: 'Low task', args: { title: 'Phase19 Docs Cleanup', assignedTo: ananyaUserId, priority: 'low', deadline: '2026-12-28' } }
    ],
    adminUser,
    {},
    data
  );
  assert.equal(planDiff.pendingAction.steps.length, 2);
  const convDiff = await conversationService.createConversation(adminUser.id, 'Diff Test');
  await conversationService.setPendingAction(convDiff.id, adminUser.id, planDiff.pendingAction);
  await chatOrchestrator.confirmPendingAction(
    { conversationId: convDiff.id, confirmationId: planDiff.pendingAction.confirmationId, decision: 'confirm' },
    adminUser
  );
  const allTasks = await dbService.findAll('tasks');
  const tHigh = allTasks.find((t) => t.title === 'Phase19 Urgent Auth');
  const tLow = allTasks.find((t) => t.title === 'Phase19 Docs Cleanup');
  assert.equal(tHigh?.priority, 'high');
  assert.equal(tLow?.priority, 'low');
  assert.notEqual(tHigh?.deadline, tLow?.deadline);

  // 6. Task + related meeting
  const planTM = await aiToolService.prepareOperatorPlan(
    [
      { toolName: 'create_task', promptText: 'Create security review task', args: { title: 'Phase19 Security Review', assignedTo: vikramUserId, priority: 'high', deadline: '2026-12-25' } },
      { toolName: 'schedule_meeting', promptText: 'Schedule security review sync', args: { title: 'Security Review Sync', date: '2026-12-22', startTime: '14:00', endTime: '15:00', participants: [vikramUserId] } }
    ],
    adminUser,
    {},
    data
  );
  assert.equal(planTM.pendingAction.steps.length, 2);

  // 7. Update two existing tasks
  const freshData = await scopedContextService.loadScopedWorkspaceData(adminUser);
  const planUpd = await aiToolService.prepareOperatorPlan(
    [
      { toolName: 'update_task', promptText: 'Update task 1 priority to critical', args: { taskId: String(tHigh.id), updates: { priority: 'critical' } } },
      { toolName: 'update_task', promptText: 'Update task 2 priority to medium', args: { taskId: String(tLow.id), updates: { priority: 'medium' } } }
    ],
    adminUser,
    {},
    freshData
  );
  const convUpd = await conversationService.createConversation(adminUser.id, 'Upd Test');
  await conversationService.setPendingAction(convUpd.id, adminUser.id, planUpd.pendingAction);
  await chatOrchestrator.confirmPendingAction(
    { conversationId: convUpd.id, confirmationId: planUpd.pendingAction.confirmationId, decision: 'confirm' },
    adminUser
  );
  assert.equal((await dbService.findById('tasks', String(tHigh.id))).priority, 'critical');
  assert.equal((await dbService.findById('tasks', String(tLow.id))).priority, 'medium');
});

test('8-10. Partial failure reporting, duplicate idempotency prevention, and ambiguous assignee clarification', async () => {
  const data = await scopedContextService.loadScopedWorkspaceData(adminUser);

  // 8. Partial failure: step 1 succeeds, step 2 fails
  const prep1 = await actionRegistry.prepareStep('create_task', {
    promptText: 'Create valid step',
    args: { title: 'Phase19 Partial OK', assignedTo: ananyaUserId, priority: 'medium', deadline: '2026-12-25' },
    user: adminUser,
    data,
    memoryContext: {}
  });
  const pendingPartial = actionRegistry.buildPendingAction([
    prep1,
    { toolName: 'update_task', actionLabel: 'Fail Step 2', args: { taskId: 'nonexistent-99999', updates: { priority: 'high' } }, promptText: '' }
  ]);
  const convP = await conversationService.createConversation(adminUser.id, 'Partial Test');
  await conversationService.setPendingAction(convP.id, adminUser.id, pendingPartial);
  const partialRes = await chatOrchestrator.confirmPendingAction(
    { conversationId: convP.id, confirmationId: pendingPartial.confirmationId, decision: 'confirm' },
    adminUser
  );
  assert.match(partialRes.message.content, /Completed 1 of 2/i);

  // 9. Duplicate confirmation / idempotency lock
  await assert.rejects(
    () => chatOrchestrator.confirmPendingAction(
      { conversationId: convP.id, confirmationId: pendingPartial.confirmationId, decision: 'confirm' },
      adminUser
    ),
    (e) => e.statusCode === 404
  );

  // 10. Ambiguous assignee triggers clarification
  await dbService.create('employees', {
    id: 'emp-ambig-ananya-2',
    userId: '999',
    name: 'Ananya Sharma',
    email: 'ananya.sharma@nexoratech.in',
    department: 'Engineering',
    position: 'Engineer',
    status: 'active'
  });
  const ambigRes = await chatOrchestrator.processChat(
    { message: 'Create two tasks for the release. Assign UI polish to Ananya and API docs to Kabir.' },
    adminUser
  );
  assert.equal(ambigRes.message.intent, 'clarification_needed');
  assert.match(ambigRes.message.content, /Multiple employees matched/i);
});

test('11. LIVE GEMINI W8: "Create two tasks for the release. Assign UI polish to Ananya and API docs to Vikram."', { skip: !ORIGINAL_GEMINI_KEY || process.env.RUN_LIVE_GEMINI !== 'true' }, async () => {
  process.env.GEMINI_API_KEY = ORIGINAL_GEMINI_KEY;
  process.env.AI_PROVIDER = 'gemini';
  try {
    // Clean up ambiguous extra employee if present
    await dbService.delete('employees', 'emp-ambig-ananya-2');
    const res = await chatOrchestrator.processChat(
      { message: 'Create two tasks for the release. Assign UI polish to Ananya and API docs to Kabir. All should be completed by Friday.' },
      adminUser
    );
    assert.equal(res.message.provider, 'gemini');
    assert.equal(res.message.intent, 'operator_multistep_proposed');
    assert.equal(res.message.pendingAction.steps.length, 2, 'Live Gemini plan must include BOTH tasks');

    const exec = await chatOrchestrator.confirmPendingAction(
      { conversationId: res.conversation.id, confirmationId: res.message.pendingAction.confirmationId, decision: 'confirm' },
      adminUser
    );
    assert.match(exec.message.content, /UI polish/i);
    assert.match(exec.message.content, /API docs/i);
    assert.equal(exec.message.executionCompleteness?.requestedActions, 2);
    assert.equal(exec.message.executionCompleteness?.plannedActions, 2);
    assert.equal(exec.message.executionCompleteness?.approvedActions, 2);
    assert.equal(exec.message.executionCompleteness?.executedActions, 2);
    assert.equal(exec.message.executionCompleteness?.verifiedActions, 2);
    assert.equal(exec.message.executionCompleteness?.isComplete, true);
  } finally {
    delete process.env.GEMINI_API_KEY;
    delete process.env.AI_PROVIDER;
  }
});

test('12. LIVE GEMINI COMPOUND: Create a task for Ananya and schedule a meeting with Kabir in one request', { skip: !ORIGINAL_GEMINI_KEY || process.env.RUN_LIVE_GEMINI !== 'true' }, async () => {
  process.env.GEMINI_API_KEY = ORIGINAL_GEMINI_KEY;
  process.env.AI_PROVIDER = 'gemini';
  try {
    const res = await chatOrchestrator.processChat(
      { message: 'Create a high-priority task for Ananya to verify SSL certificate renewal by Friday and schedule a 30-minute SSL Sync meeting with Kabir tomorrow at 3pm.' },
      adminUser
    );
    assert.equal(res.message.provider, 'gemini');
    assert.equal(res.message.intent, 'operator_multistep_proposed');
    const stepTools = res.message.pendingAction.steps.map((s) => s.toolName);
    assert.ok(stepTools.includes('create_task'), 'Must include create_task');
    assert.ok(stepTools.includes('schedule_meeting'), 'Must include schedule_meeting');

    const exec = await chatOrchestrator.confirmPendingAction(
      { conversationId: res.conversation.id, confirmationId: res.message.pendingAction.confirmationId, decision: 'confirm' },
      adminUser
    );
    assert.equal(exec.message.executionCompleteness?.isComplete, true);
    assert.equal(exec.message.executionCompleteness?.executedActions, 2);
  } finally {
    delete process.env.GEMINI_API_KEY;
    delete process.env.AI_PROVIDER;
  }
});
