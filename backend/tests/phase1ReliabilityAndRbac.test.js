const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase1-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDataDir;
process.env.AI_PROVIDER = 'local-engine';

const seedData = require('../seedDatabase');
const app = require('../server');
const aiToolService = require('../services/ai/aiToolService');

let server;
let baseUrl;
let adminToken;
let managerToken;
let employeeToken;

async function apiReq(method, route, { token = null, body = null, headers = {} } = {}) {
  const reqHeaders = { 'Content-Type': 'application/json', ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: reqHeaders,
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
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api`;

  adminToken = await login('arjun.rao@nexoratech.in', 'Nexora@123'); // id=1
  managerToken = await login('rohan.iyer@nexoratech.in', 'Nexora@123'); // id=2 (Engineering)
  employeeToken = await login('ananya.menon@nexoratech.in', 'Nexora@123'); // id=3 (Engineering)
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('REST RBAC hardening across employees, tasks, and alerts', async () => {
  // 1. Employees directory RBAC + salary stripping
  const [adminEmps, mgrEmps, empEmps] = await Promise.all([
    apiReq('GET', '/employees', { token: adminToken }),
    apiReq('GET', '/employees', { token: managerToken }),
    apiReq('GET', '/employees', { token: employeeToken })
  ]);
  assert.equal(adminEmps.status, 200);
  assert.equal(adminEmps.json.data.employees.length, 16);
  assert.equal(mgrEmps.status, 200);
  assert.ok(mgrEmps.json.data.employees.length < 16, 'Manager only sees scoped team/department');
  assert.ok(mgrEmps.json.data.employees.every((e) => e.salary === undefined), 'Manager cannot see salaries');
  assert.equal(empEmps.status, 403, 'Employee cannot list employee directory');

  // Employee can read own employee record (id=3) without salary, blocked from others (id=4)
  const selfEmp = await apiReq('GET', '/employees/3', { token: employeeToken });
  assert.equal(selfEmp.status, 200);
  assert.equal(selfEmp.json.data.employee.salary, undefined);
  const otherEmp = await apiReq('GET', '/employees/4', { token: employeeToken });
  assert.equal(otherEmp.status, 403);

  // Manager blocked from viewing employee outside their department/team (id=14 is Operations)
  const mgrOtherEmp = await apiReq('GET', '/employees/14', { token: managerToken });
  assert.equal(mgrOtherEmp.status, 403);

  // 2. Tasks RBAC
  const empTasks = await apiReq('GET', '/tasks', { token: employeeToken });
  assert.equal(empTasks.status, 200);
  assert.ok(empTasks.json.data.tasks.every((t) => String(t.assignedTo) === '3'));

  // Task #1 is assignedTo='14'
  const empGetOtherTask = await apiReq('GET', '/tasks/1', { token: employeeToken });
  assert.equal(empGetOtherTask.status, 403);
  const empPutOtherTask = await apiReq('PUT', '/tasks/1', {
    token: employeeToken,
    body: { status: 'completed' }
  });
  assert.equal(empPutOtherTask.status, 403);

  // Employee cannot alter priority/deadline on their own task (#8 is assignedTo='3')
  const empRestrictedField = await apiReq('PUT', '/tasks/8', {
    token: employeeToken,
    body: { priority: 'low' }
  });
  assert.equal(empRestrictedField.status, 403);

  // 3. Alerts RBAC: employee cannot see private alert assigned to userId='5'
  const empAlerts = await apiReq('GET', '/alerts', { token: employeeToken });
  assert.equal(empAlerts.status, 200);
  assert.ok(empAlerts.json.data.alerts.every((a) => !a.userId || String(a.userId) === '3'));
});

test('Planner-to-Registry parity and audited tools execution + RBAC', async () => {
  // Verify every operatorPlanner route exists in actionRegistry
  const plannerSrc = fs.readFileSync(path.join(__dirname, '../services/ai/operatorPlanner.js'), 'utf8');
  const plannerTools = [...new Set([...plannerSrc.matchAll(/return '([a-z0-9_]+)'/g)].map((m) => m[1]))];
  for (const tName of plannerTools) {
    assert.ok(aiToolService.registry.getTool(tName), `Tool "${tName}" from operatorPlanner must be registered`);
  }

  // Test read/query tools via unified /ai/chat
  const queries = [
    { token: adminToken, msg: 'Find active employees skilled in React', expect: 'Ananya Menon' },
    { token: adminToken, msg: 'Show employee stats', expect: 'Workforce Statistics' },
    { token: adminToken, msg: 'View Ananya Menon performance', expect: 'Performance Overview' },
    { token: adminToken, msg: 'Find inactive employees', expect: 'Diya Nair' },
    { token: adminToken, msg: 'Compare employee workloads and identify who has capacity', expect: 'Workload & Capacity' },
    { token: adminToken, msg: 'Find overdue tasks assigned to Kabir Sethi', expect: 'Kabir Sethi' },
    { token: adminToken, msg: 'Inspect task #9 details', expect: 'Delay Risk' },
    { token: adminToken, msg: 'Show team progress', expect: 'Teams in Scope' },
    { token: adminToken, msg: 'Show my daily triage', expect: 'Daily Attention Triage' },
    { token: employeeToken, msg: 'Check my compliance status', expect: 'Your Compliance Status' },
    { token: adminToken, msg: 'Check system health', expect: 'CentralOps System Health' },
    { token: adminToken, msg: 'Search the workspace for FinTrack', expect: 'Search Results' },
    { token: employeeToken, msg: 'View my profile and recent activity', expect: 'My Profile' },
    { token: adminToken, msg: 'Search audit logs for TASK_CREATED', expect: 'Audit Trail' },
    { token: adminToken, msg: 'Search scheduled interviews', expect: 'Candidate Interview Pipeline' },
    { token: adminToken, msg: 'List active alerts', expect: 'Matching Alerts & Incidents' },
    { token: adminToken, msg: 'Take me to the employee responsible for incident #1', expect: 'Neha Reddy' }
  ];

  for (const q of queries) {
    const res = await apiReq('POST', '/ai/chat', { token: q.token, body: { message: q.msg } });
    assert.equal(res.status, 200, `Query failed: "${q.msg}" -> ${JSON.stringify(res.json)}`);
    assert.ok(
      res.json.data.message.content.includes(q.expect),
      `Expected "${q.expect}" in reply to "${q.msg}", got:\n${res.json.data.message.content}`
    );
  }

  // Employee RBAC check on admin/manager tools
  const empSysHealth = await apiReq('POST', '/ai/chat', {
    token: employeeToken,
    body: { message: 'Check system health' }
  });
  assert.equal(empSysHealth.status, 200);
  assert.equal(empSysHealth.json.data.message.intent, 'rbac_boundary');

  // Confirmable bulk tool: remind_task_owners
  const beforeNotifs = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'notifications.json'), 'utf8')).length;
  const remProp = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Find all overdue high-priority tasks and remind their owners' }
  });
  assert.equal(remProp.status, 200);
  const remPending = remProp.json.data.message.pendingAction;
  assert.ok(remPending, 'remind_task_owners must require confirmation');
  assert.equal(remPending.toolName, 'remind_task_owners');
  const remExec = await apiReq('POST', '/ai/actions/confirm', {
    token: adminToken,
    body: {
      conversationId: remProp.json.data.conversation.id,
      confirmationId: remPending.confirmationId,
      decision: 'confirm'
    }
  });
  assert.equal(remExec.status, 200);
  assert.ok(remExec.json.data.executed);
  const afterNotifs = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'notifications.json'), 'utf8')).length;
  assert.ok(afterNotifs > beforeNotifs, 'Reminders must persist real notifications');
});

test('Multi-turn task clarification, pendingAction modification, idempotency, timeout, and admin kill switch', async () => {
  // 1. Multi-turn task clarification + pendingAction modification
  const convRes = await apiReq('POST', '/ai/conversations', { token: managerToken, body: { title: 'Phase 1 Flow' } });
  const convId = convRes.json.data.conversation.id;

  const t1 = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: { conversationId: convId, message: 'Create a high-priority task for Kabir' }
  });
  assert.equal(t1.status, 200);
  assert.equal(t1.json.data.message.needsClarification, true);

  const t2 = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: { conversationId: convId, message: 'Complete the database migration by Friday' }
  });
  assert.equal(t2.status, 200);
  assert.ok(t2.json.data.message.pendingAction, 'Task preview card should be generated after clarification');
  assert.equal(t2.json.data.message.pendingAction.args.priority, 'high');
  assert.equal(t2.json.data.message.pendingAction.args.assigneeName, 'Kabir Sethi');

  // Modify pending action naturally before confirming
  const t3 = await apiReq('POST', '/ai/chat', {
    token: managerToken,
    body: { conversationId: convId, message: 'Actually change its priority to critical instead' }
  });
  assert.equal(t3.status, 200);
  const modPending = t3.json.data.message.pendingAction;
  assert.ok(modPending, 'Modification should produce an updated pendingAction');
  assert.equal(modPending.args.priority, 'critical');

  const t4 = await apiReq('POST', '/ai/actions/confirm', {
    token: managerToken,
    body: { conversationId: convId, confirmationId: modPending.confirmationId, decision: 'confirm' }
  });
  assert.equal(t4.status, 200);
  const createdTaskId = t4.json.data.result.recordId;
  const dbTasks = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'tasks.json'), 'utf8'));
  const savedTask = dbTasks.find((t) => String(t.id) === String(createdTaskId));
  assert.ok(savedTask);
  assert.equal(savedTask.priority, 'critical');
  assert.equal(String(savedTask.assignedTo), '4');

  // 2. Idempotency-Key prevents duplicate execution
  const idemConv = await apiReq('POST', '/ai/conversations', { token: adminToken, body: { title: 'Idem' } });
  const idemId = idemConv.json.data.conversation.id;
  const [r1, r2] = await Promise.all([
    apiReq('POST', '/ai/chat', {
      token: adminToken,
      headers: { 'Idempotency-Key': 'phase1-key-123' },
      body: { conversationId: idemId, message: 'Show employee stats' }
    }),
    apiReq('POST', '/ai/chat', {
      token: adminToken,
      headers: { 'Idempotency-Key': 'phase1-key-123' },
      body: { conversationId: idemId, message: 'Show employee stats' }
    })
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r1.json.data.message.id, r2.json.data.message.id);

  // 3. Tool execution timeout protection
  aiToolService.registerTool({
    name: 'slow_test_tool',
    module: 'diagnostics',
    label: 'Slow Test Tool',
    kind: 'query',
    idempotent: false,
    requiresConfirmation: false,
    timeoutMs: 40,
    async execute() {
      await new Promise((r) => setTimeout(r, 200));
      return { message: 'too late' };
    }
  });
  await assert.rejects(
    () => aiToolService.registry.executeStep({ toolName: 'slow_test_tool', args: {} }, { user: { id: '1', role: 'admin', name: 'Arjun' } }),
    (err) => err.statusCode === 504 && err.code === 'EXECUTION_TIMEOUT'
  );

  // 4. Admin Kill Switch RBAC & enforcement
  const mgrKill = await apiReq('PUT', '/ai/kill-switch', {
    token: managerToken,
    body: { aiEnabled: false }
  });
  assert.equal(mgrKill.status, 403);

  const adminDisable = await apiReq('PUT', '/ai/kill-switch', {
    token: adminToken,
    body: { aiEnabled: false, reason: 'Scheduled maintenance' }
  });
  assert.equal(adminDisable.status, 200);
  assert.equal(adminDisable.json.data.killSwitch.aiEnabled, false);

  const blockedChat = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Show employee stats' }
  });
  assert.equal(blockedChat.status, 503);

  const adminEnable = await apiReq('PUT', '/ai/kill-switch', {
    token: adminToken,
    body: { aiEnabled: true, reason: null }
  });
  assert.equal(adminEnable.status, 200);
  assert.equal(adminEnable.json.data.killSwitch.aiEnabled, true);
});

test('Confirmable Phase 1 mutation tools persist real database changes across modules', async () => {
  const confirmChat = async (token, message) => {
    const res = await apiReq('POST', '/ai/chat', { token, body: { message } });
    assert.equal(res.status, 200);
    const pending = res.json.data.message.pendingAction;
    assert.ok(pending, `Expected pendingAction for "${message}"`);
    const exec = await apiReq('POST', '/ai/actions/confirm', {
      token,
      body: {
        conversationId: res.json.data.conversation.id,
        confirmationId: pending.confirmationId,
        decision: 'confirm'
      }
    });
    assert.equal(exec.status, 200);
    assert.equal(exec.json.data.executed, true);
    return exec.json.data.result;
  };

  // 1. escalate_delayed_tasks
  const escRes = await confirmChat(adminToken, 'Escalate all overdue tasks');
  assert.ok(escRes.message.includes('Escalated'));

  // 2. redistribute_workload
  const rebRes = await confirmChat(adminToken, 'Redistribute team workload');
  assert.ok(rebRes.message.includes('Redistributed'));

  // 3. convert_meeting_actions_to_tasks (meeting #1 has 1 open action item)
  const beforeTasksCount = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'tasks.json'), 'utf8')).length;
  const convMtgRes = await confirmChat(adminToken, 'Convert meeting #1 action items into tasks');
  assert.ok(convMtgRes.message.includes('Converted'));
  const afterTasksCount = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'tasks.json'), 'utf8')).length;
  assert.ok(afterTasksCount > beforeTasksCount);

  // 4. complete_meeting on meeting #2
  const compMtgRes = await confirmChat(adminToken, 'Complete meeting #2 notes: Verified OAuth fix');
  assert.ok(compMtgRes.message.includes('completed'));

  // 5. notify_users
  const notifRes = await confirmChat(adminToken, 'Notify the Engineering manager about release readiness');
  assert.ok(notifRes.message.includes('Delivered'));

  // 6. run_operations_scan & run_compliance_check (admin)
  const scanRes = await confirmChat(adminToken, 'Run an operations intelligence scan');
  assert.ok(scanRes.message.includes('Operations Intelligence Scan Completed'));

  const compChkRes = await confirmChat(adminToken, 'Run compliance check');
  assert.ok(compChkRes.message.includes('Compliance gap check finished'));
});

