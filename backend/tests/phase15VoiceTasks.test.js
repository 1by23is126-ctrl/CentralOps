const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase15-tasks-'));
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_phase15_enterprise_key_32chars';

const seedDatabase = require('../seedDatabase');
const app = require('../server');
delete process.env.AI_PROVIDER;
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;

const chatOrchestrator = require('../services/ai/chatOrchestrator');
const dbService = require('../utils/dbService');

let adminUser;
let managerUser;
let employeeUser;
let ananyaEmp;
let vikramEmp;
let outOfScopeEmp;

test.before(async () => {
  await seedDatabase();
  const users = await dbService.findAll('users');
  const employees = await dbService.findAll('employees');

  adminUser = users.find((u) => u.email === 'arjun.rao@nexoratech.in');
  managerUser = users.find((u) => u.email === 'rohan.iyer@nexoratech.in');
  employeeUser = users.find((u) => u.email === 'ananya.menon@nexoratech.in');

  const managerEmp = employees.find((e) => String(e.userId) === String(managerUser.id));
  ananyaEmp = employees.find((e) => e.email === 'ananya.menon@nexoratech.in');
  vikramEmp = employees.find((e) => e.department === 'Engineering' && String(e.userId) !== String(ananyaEmp.userId) && String(e.userId) !== String(managerUser.id));
  outOfScopeEmp = employees.find((e) => e.department && managerEmp?.department && e.department !== managerEmp.department && String(e.userId) !== String(adminUser.id));
});

test.after(async () => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1-3, 6-12, 16-18: Voice task creation, notifications, follow-ups, notes, on-hold, complete, cancel & persistence', async () => {
  // 13/1. Create high-priority task with deadline via natural voice command
  const createRes = await chatOrchestrator.processChat(
    { message: 'CentralOps, assign Ananya a high-priority task to complete the Google Calendar integration by Monday and notify her.' },
    adminUser
  );
  assert.ok(['operator_action_proposed', 'operator_multistep_proposed'].includes(createRes.message.intent));
  const createStep = createRes.message.pendingAction.steps?.[0] || createRes.message.pendingAction;
  assert.equal(createStep.toolName, 'create_task');
  assert.equal(createStep.args.priority, 'high');

  const convId = createRes.conversation.id;

  // Voice confirmation ("Confirm")
  const confirmed = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Confirm' },
    adminUser
  );
  assert.match(confirmed.message.content, /Google Calendar/i);

  // Verify persisted task & notification in DB
  const tasks = await dbService.findAll('tasks');
  const calTask = tasks.find((t) => /google calendar/i.test(t.title));
  assert.ok(calTask, 'Google Calendar task must be persisted in database');
  assert.equal(String(calTask.assignedTo), String(ananyaEmp.userId));
  assert.equal(calTask.priority, 'high');

  const notifs = await dbService.findAll('notifications');
  const taskNotif = notifs.find((n) => String(n.metadata?.taskId) === String(calTask.id));
  assert.ok(taskNotif, 'Task assignment notification must be persisted for assignee');

  // 7. Follow-up: "Make it critical priority."
  const prioProp = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Make it critical priority.' },
    adminUser
  );
  assert.equal(prioProp.message.pendingAction.toolName, 'update_task');
  await chatOrchestrator.processChat({ conversationId: convId, message: 'Yes' }, adminUser);
  const afterPrio = await dbService.findById('tasks', String(calTask.id));
  assert.equal(afterPrio.priority, 'critical');

  // 8. Follow-up: "Move the deadline to Friday."
  const dlProp = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Move the deadline to Friday.' },
    adminUser
  );
  assert.equal(dlProp.message.pendingAction.toolName, 'update_task');
  await chatOrchestrator.processChat({ conversationId: convId, message: 'Confirm' }, adminUser);

  // Add note to task
  const noteProp = await chatOrchestrator.processChat(
    { conversationId: convId, message: `Add a note to task #${calTask.id}: Verify OAuth refresh tokens` },
    adminUser
  );
  assert.equal(noteProp.message.pendingAction.toolName, 'update_task');
  await chatOrchestrator.processChat({ conversationId: convId, message: 'Confirm' }, adminUser);
  const afterNote = await dbService.findById('tasks', String(calTask.id));
  assert.ok(Array.isArray(afterNote.comments) && afterNote.comments.some((c) => /OAuth refresh tokens/i.test(c.text)));

  // 9. "What other tasks does she have?"
  const otherTasks = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'What other tasks does she have?' },
    adminUser
  );
  assert.ok(otherTasks.message.content.length > 0);

  // 10. "Show me overdue tasks."
  const overdueRes = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Show me overdue tasks.' },
    adminUser
  );
  assert.ok(overdueRes.message.content.length > 0);

  // Put on hold -> blocked
  const holdProp = await chatOrchestrator.processChat(
    { conversationId: convId, message: `Put task #${calTask.id} on hold.` },
    adminUser
  );
  assert.equal(holdProp.message.pendingAction.toolName, 'update_task_status');
  await chatOrchestrator.processChat({ conversationId: convId, message: 'Confirm' }, adminUser);
  const afterHold = await dbService.findById('tasks', String(calTask.id));
  assert.equal(afterHold.status, 'blocked');

  // 11. Complete task
  const compProp = await chatOrchestrator.processChat(
    { conversationId: convId, message: `Mark task #${calTask.id} as completed.` },
    adminUser
  );
  await chatOrchestrator.processChat({ conversationId: convId, message: 'Confirm' }, adminUser);
  const afterComp = await dbService.findById('tasks', String(calTask.id));
  assert.equal(afterComp.status, 'completed');
  assert.equal(afterComp.progress, 100);

  // 12. Cancel task
  const cancelProp = await chatOrchestrator.processChat(
    { conversationId: convId, message: `Cancel task #${calTask.id}.` },
    adminUser
  );
  await chatOrchestrator.processChat({ conversationId: convId, message: 'Confirm' }, adminUser);
  const afterCancel = await dbService.findById('tasks', String(calTask.id));
  assert.equal(afterCancel.status, 'cancelled');
});

test('4-5, 7b, 13-15: Multi-task creation, reassignment from A to B, team assignment, STT typo, ambiguity & RBAC', async () => {
  // 4. Multi-task batch creation
  const multiProp = await chatOrchestrator.processChat(
    {
      message: `Create three tasks for the upcoming release. Assign authentication work to ${ananyaEmp.name.split(' ')[0]}, frontend testing to ${vikramEmp.name.split(' ')[0]} and API testing to Rohan. All should be completed by Friday.`
    },
    adminUser
  );
  assert.equal(multiProp.message.intent, 'operator_multistep_proposed');
  assert.equal(multiProp.message.pendingAction.steps.length, 3);

  const multiExec = await chatOrchestrator.processChat(
    { conversationId: multiProp.conversation.id, message: 'Confirm' },
    adminUser
  );
  assert.ok(multiExec.message.content.length > 0);

  // Reassign from A to B
  const tasks = await dbService.findAll('tasks');
  const authTask = tasks.find((t) => /authentication/i.test(t.title));
  assert.ok(authTask);

  const reassignProp = await chatOrchestrator.processChat(
    { message: `Reassign task #${authTask.id} from ${ananyaEmp.name.split(' ')[0]} to ${vikramEmp.name.split(' ')[0]}.` },
    adminUser
  );
  assert.equal(reassignProp.message.pendingAction.toolName, 'assign_task');
  assert.equal(String(reassignProp.message.pendingAction.args.assignedTo), String(vikramEmp.userId));

  // 14. STT typo ("Ananyaa")
  const typoProp = await chatOrchestrator.processChat(
    { message: 'Create a task for Ananyaa to audit Redis cache by Friday.' },
    adminUser
  );
  assert.equal(typoProp.message.pendingAction.toolName, 'create_task');
  assert.equal(String(typoProp.message.pendingAction.args.assignedTo), String(ananyaEmp.userId));

  // 13. Ambiguous employee name clarification
  await dbService.withCollectionLock('employees', async () => {
    const emps = (await dbService._readFileRaw('employees')) || [];
    emps.push({
      id: 'emp-dup-ananya-t15',
      userId: 'user-dup-ananya-t15',
      employeeId: 'NX-998',
      name: 'Ananya Verma',
      email: 'ananya.verma@nexoratech.in',
      department: 'Human Resources',
      role: 'employee',
      status: 'active'
    });
    await dbService._writeFileRaw('employees', emps);
  });

  const ambigRes = await chatOrchestrator.processChat(
    { message: 'Create a task for Ananya to review security logs by Friday.' },
    adminUser
  );
  assert.equal(ambigRes.message.intent, 'clarification_needed');
  assert.match(ambigRes.message.content, /Multiple employees matched/i);

  // 15. RBAC enforcement: employee cannot create task; out-of-scope manager cannot assign outside scope
  const empDeny = await chatOrchestrator.processChat(
    { message: `Create a task for ${vikramEmp.name} to fix staging by Friday.` },
    employeeUser
  );
  assert.match(empDeny.message.content, /does not have authorization|Access denied|restricted/i);

  if (outOfScopeEmp) {
    const mgrDeny = await chatOrchestrator.processChat(
      { message: `Assign task #${authTask.id} to ${outOfScopeEmp.name}.` },
      managerUser
    );
    assert.match(mgrDeny.message.content, /authorized|clarification|scope|Which employee/i);
  }
});
