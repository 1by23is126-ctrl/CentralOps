const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase7-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.AI_PROVIDER = 'local-engine';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'phase7-test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET = 'phase7-test-refresh-secret-1234567890';

const seedDatabase = require('../seedDatabase');
const authService = require('../services/authService');
const dbService = require('../utils/dbService');
const chatOrchestrator = require('../services/ai/chatOrchestrator');
const aiToolService = require('../services/ai/aiToolService');
const { planOperatorActions } = require('../services/ai/operatorPlanner');
const { incidentService } = require('../services/incidentService');

let adminUser;
let managerUser;
let employeeUser;

test.before(async () => {
  await seedDatabase();
  const users = await dbService.read('users');
  adminUser = users.find((u) => u.role === 'admin');
  managerUser = users.find((u) => u.role === 'manager');
  employeeUser = users.find((u) => u.role === 'employee');

  const adminLogin = await authService.login(adminUser.email, 'Nexora@123');
  adminUser = adminLogin.user;
  const mgrLogin = await authService.login(managerUser.email, 'Nexora@123');
  managerUser = mgrLogin.user;
  const empLogin = await authService.login(employeeUser.email, 'Nexora@123');
  employeeUser = empLogin.user;
});

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('All Section 1 & Section 6 natural-language commands route to registered tools', async () => {
  const samplePrompts = [
    ['Show me all employees who have pending tasks.', 'search_employees'],
    ["Find employees who haven't completed their assigned work.", 'search_employees'],
    ['Assign Ananya Menon to the infrastructure project.', 'assign_employee_to_project'],
    ['Show me the workload distribution across departments.', 'get_analytics_summary'],
    ['Find tasks that haven\'t been updated in the last seven days.', 'search_tasks'],
    ["Check everyone's calendar availability before scheduling.", 'check_meeting_availability'],
    ['Create a Google Meet link.', 'create_google_meet_link'],
    ['Show me all unresolved critical incidents.', 'search_alerts'],
    ['Escalate the oldest unresolved incident.', 'escalate_incident'],
    ['Give me a complete operational performance report.', 'generate_report'],
    ['Which department has the most overdue tasks?', 'get_analytics_summary'],
    ['Show me the current task completion rate.', 'get_analytics_summary'],
    ['Identify operational bottlenecks.', 'get_operational_risks'],
    ['Schedule a weekly project review every Monday at 11 AM.', 'schedule_meeting'],
    ['Identify critical incidents that have remained unresolved and escalate them.', 'escalate_unresolved_critical_incidents']
  ];

  for (const [prompt, expectedTool] of samplePrompts) {
    const plan = planOperatorActions(prompt, {
      registry: aiToolService.registry,
      data: { employees: [], tasks: [], meetings: [], departments: [], teams: [], projects: [], alerts: [] },
      memoryContext: {},
      user: adminUser
    });
    assert.ok(plan.steps.length > 0, `Expected planned step for "${prompt}"`);
    assert.equal(plan.steps[0].toolName, expectedTool, `Prompt "${prompt}" routed to ${plan.steps[0].toolName}`);
    assert.ok(aiToolService.registry.getTool(expectedTool), `Tool "${expectedTool}" must exist in registry`);
  }
});

test('Multi-turn meeting clarification preserves context for title and duration', async () => {
  const t1 = await chatOrchestrator.processChat(
    { message: 'Schedule a meeting with Ananya Menon tomorrow at 11 AM.' },
    adminUser
  );
  assert.equal(t1.message.needsClarification, true);
  assert.match(t1.message.content, /about/i);

  const convId = t1.conversation.id;
  const t2 = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Project review.' },
    adminUser
  );
  assert.equal(t2.message.needsClarification, true);
  assert.match(t2.message.content, /duration/i);

  const t3 = await chatOrchestrator.processChat(
    { conversationId: convId, message: '30 minutes.' },
    adminUser
  );
  assert.ok(t3.message.pendingAction, 'Expected pendingAction after title and duration clarification');
  assert.equal(t3.message.pendingAction.toolName, 'schedule_meeting');
  assert.equal(t3.message.pendingAction.args.title, 'Project review');
  assert.equal(t3.message.pendingAction.args.startTime, '11:00');
  assert.equal(t3.message.pendingAction.args.endTime, '11:30');
});

test('Follow-up context handles ordinal meeting cancellation and department replay', async () => {
  // List meetings first to populate lastMeetingIds
  const listRes = await chatOrchestrator.processChat(
    { message: 'Find scheduled meetings' },
    adminUser
  );
  const convId = listRes.conversation.id;
  assert.ok(listRes.conversation.memoryContext?.lastMeetingIds?.length >= 2);
  const secondMeetingId = listRes.conversation.memoryContext.lastMeetingIds[1];

  const cancelRes = await chatOrchestrator.processChat(
    { conversationId: convId, message: 'Cancel the second meeting.' },
    adminUser
  );
  assert.equal(cancelRes.message.pendingAction?.toolName, 'cancel_meeting');
  assert.equal(String(cancelRes.message.pendingAction?.args?.meetingId), String(secondMeetingId));

  // Query employees with pending tasks, then "Do the same for the Engineering department."
  const empRes = await chatOrchestrator.processChat(
    { message: 'Show me all employees who have pending tasks.' },
    adminUser
  );
  assert.match(empRes.message.content, /Matching Employees/i);
  const replayRes = await chatOrchestrator.processChat(
    { conversationId: empRes.conversation.id, message: 'Do the same for the Engineering department.' },
    adminUser
  );
  assert.match(replayRes.message.content, /Engineering/i);
});

test('Workflow 1: Find all overdue tasks and notify responsible employees', async () => {
  const res = await chatOrchestrator.processChat(
    { message: 'Find all overdue tasks and notify the responsible employees.' },
    adminUser
  );
  assert.match(res.message.content, /Matching Tasks/i);
  assert.ok(res.message.pendingAction, 'Expected notify_users confirmation gate');
  assert.equal(res.message.pendingAction.toolName, 'notify_users');
  assert.ok(res.message.pendingAction.args.userIds.length > 0);

  const confirmed = await chatOrchestrator.confirmPendingAction(
    {
      conversationId: res.conversation.id,
      confirmationId: res.message.pendingAction.confirmationId,
      decision: 'confirm'
    },
    adminUser
  );
  assert.match(confirmed.message.content, /Notification/i);
});

test('Workflow 2 & 3: Recurring weekly meeting series and bulk critical incident escalation', async () => {
  const recRes = await chatOrchestrator.processChat(
    { message: 'Schedule a weekly project review every Monday at 11 AM.' },
    adminUser
  );
  assert.equal(recRes.message.pendingAction?.toolName, 'schedule_meeting');
  assert.equal(recRes.message.pendingAction?.args?.recurrence?.frequency, 'weekly');

  const recConfirmed = await chatOrchestrator.confirmPendingAction(
    {
      conversationId: recRes.conversation.id,
      confirmationId: recRes.message.pendingAction.confirmationId,
      decision: 'confirm'
    },
    adminUser
  );
  assert.match(recConfirmed.message.content, /Scheduled \*\*4 of 4\*\*/i);

  // Create a critical incident and test bulk escalation workflow
  await incidentService.createIncident(
    {
      title: 'Core Gateway Outage',
      message: 'API gateway returning 502s',
      severity: 'critical',
      department: 'Engineering'
    },
    adminUser
  );

  const escRes = await chatOrchestrator.processChat(
    { message: 'Identify critical incidents that have remained unresolved and escalate them.' },
    adminUser
  );
  assert.equal(escRes.message.pendingAction?.toolName, 'escalate_unresolved_critical_incidents');
  const escConfirmed = await chatOrchestrator.confirmPendingAction(
    {
      conversationId: escRes.conversation.id,
      confirmationId: escRes.message.pendingAction.confirmationId,
      decision: 'confirm'
    },
    adminUser
  );
  assert.match(escConfirmed.message.content, /Escalated \*\*/i);

  // RBAC: employee cannot escalate incidents or assign employees to projects
  const empDeny = await chatOrchestrator.processChat(
    { message: 'Assign Ananya Menon to the infrastructure project.' },
    employeeUser
  );
  assert.equal(empDeny.message.intent, 'rbac_boundary');
});
