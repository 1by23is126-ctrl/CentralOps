const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-features-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDataDir;
process.env.AI_PROVIDER = 'local-engine';

const seedData = require('../seedDatabase');
const app = require('../server');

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
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.json)}`);
  return res.json.data.accessToken;
}

test.before(async () => {
  await seedData({ dataDir: tempDataDir });
  await new Promise((resolve) => {
    server = app.listen(Number(process.env.TEST_PORT) || 0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api`;

  adminToken = await login('arjun.rao@nexoratech.in', 'Nexora@123');
  managerToken = await login('rohan.iyer@nexoratech.in', 'Nexora@123');
  employeeToken = await login('ananya.menon@nexoratech.in', 'Nexora@123');
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('Seed idempotency and non-destructive preservation of custom accounts', async () => {
  // Add a custom non-Nexora user account before re-seeding
  const usersPath = path.join(tempDataDir, 'users.json');
  const beforeUsers = JSON.parse(fs.readFileSync(usersPath, 'utf8'));
  const customUser = {
    id: '999',
    name: 'Custom Real User',
    email: 'real.custom@external.org',
    password: 'hashed-custom-password',
    role: 'employee',
    isActive: true
  };
  fs.writeFileSync(usersPath, JSON.stringify([...beforeUsers, customUser], null, 2));

  // Run seedData twice
  await seedData({ dataDir: tempDataDir });
  const firstRunTasks = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'tasks.json'), 'utf8'));
  await seedData({ dataDir: tempDataDir });
  const secondRunTasks = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'tasks.json'), 'utf8'));
  const afterUsers = JSON.parse(fs.readFileSync(usersPath, 'utf8'));

  assert.equal(firstRunTasks.length, secondRunTasks.length);
  assert.equal(afterUsers.length, beforeUsers.length + 1);
  const preserved = afterUsers.find((u) => u.email === 'real.custom@external.org');
  assert.ok(preserved, 'Custom non-seed user must be preserved');
  assert.equal(preserved.password, 'hashed-custom-password');
});

test('Database referential integrity across all collections', () => {
  const read = (f) => JSON.parse(fs.readFileSync(path.join(tempDataDir, f), 'utf8'));
  const users = read('users.json');
  const employees = read('employees.json');
  const departments = read('departments.json');
  const projects = read('projects.json');
  const teams = read('teams.json');
  const tasks = read('tasks.json');
  const meetings = read('meetings.json');
  const interviews = read('interviews.json');
  const notifications = read('notifications.json');
  const auditLogs = read('auditLogs.json');

  const userIds = new Set(users.map((u) => String(u.id)));
  const projectNames = new Set(projects.map((p) => p.name));
  const taskIds = new Set(tasks.map((t) => String(t.id)));

  for (const emp of employees) {
    assert.ok(userIds.has(String(emp.userId)), `Employee ${emp.name} missing userId`);
    if (emp.managerId) assert.ok(userIds.has(String(emp.managerId)), `Employee ${emp.name} invalid managerId`);
  }

  for (const dept of departments) {
    assert.ok(userIds.has(String(dept.departmentHeadId)), `Dept ${dept.name} invalid head`);
    const actualCount = employees.filter((e) => e.department === dept.name).length;
    assert.equal(dept.employeeCount, actualCount, `Dept ${dept.name} employeeCount mismatch`);
  }

  for (const proj of projects) {
    assert.ok(userIds.has(String(proj.projectManagerId)), `Project ${proj.name} invalid PM`);
    for (const uid of proj.assignedEmployeeIds) {
      assert.ok(userIds.has(String(uid)), `Project ${proj.name} invalid assignedEmployeeId ${uid}`);
    }
  }

  for (const team of teams) {
    assert.ok(userIds.has(String(team.managerId)), `Team ${team.name} invalid managerId`);
    for (const m of team.members) {
      assert.ok(userIds.has(String(m.userId)), `Team ${team.name} invalid member ${m.userId}`);
    }
  }

  for (const task of tasks) {
    if (task.assignedTo) assert.ok(userIds.has(String(task.assignedTo)), `Task #${task.id} invalid assignedTo`);
    assert.ok(userIds.has(String(task.assignedBy)), `Task #${task.id} invalid assignedBy`);
    assert.ok(projectNames.has(task.projectName), `Task #${task.id} unknown projectName ${task.projectName}`);
    for (const dep of task.dependencies || []) {
      assert.ok(taskIds.has(String(dep)), `Task #${task.id} invalid dependency ${dep}`);
    }
  }

  for (const mtg of meetings) {
    assert.ok(userIds.has(String(mtg.organizer)), `Meeting #${mtg.id} invalid organizer`);
    for (const pid of mtg.participants) {
      assert.ok(userIds.has(String(pid)), `Meeting #${mtg.id} invalid participant ${pid}`);
    }
  }

  for (const iv of interviews) {
    for (const uid of iv.interviewers) {
      assert.ok(userIds.has(String(uid)), `Interview #${iv.id} invalid interviewer ${uid}`);
    }
  }

  for (const n of notifications) {
    assert.ok(userIds.has(String(n.userId)), `Notification ${n.id} invalid userId`);
  }

  for (const log of auditLogs) {
    assert.ok(userIds.has(String(log.performedBy)), `AuditLog ${log.id} invalid performedBy`);
  }
});

test('All application workflows, dashboards, RBAC, and CRUD endpoints work on seeded data', async () => {
  // 1. Dashboards for Admin, Manager, Employee
  const [adminDash, mgrDash, empDash] = await Promise.all([
    apiReq('GET', '/analytics/dashboard', { token: adminToken }),
    apiReq('GET', '/analytics/dashboard', { token: managerToken }),
    apiReq('GET', '/analytics/dashboard', { token: employeeToken })
  ]);
  assert.equal(adminDash.status, 200);
  assert.equal(adminDash.json.data.dashboard.overview.totalEmployees, 16);
  assert.equal(mgrDash.status, 200);
  assert.ok(mgrDash.json.data.dashboard.teamOverview.totalMembers >= 5);
  assert.ok(mgrDash.json.data.dashboard.delayRisks.count > 0);
  assert.equal(empDash.status, 200);
  assert.equal(empDash.json.data.dashboard.overview.myTasks, 8);

  // 2. Employees & Teams
  const empList = await apiReq('GET', '/employees?department=Engineering', { token: adminToken });
  assert.equal(empList.status, 200);
  assert.equal(empList.json.data.employees.length, 6);

  const teamsRes = await apiReq('GET', '/teams', { token: employeeToken });
  assert.equal(teamsRes.status, 200);
  assert.ok(teamsRes.json.data.teams[0].members[0].name, 'Team members should be enriched with names');

  // 3. Tasks CRUD & stats
  const taskStats = await apiReq('GET', '/tasks/stats', { token: adminToken });
  assert.equal(taskStats.status, 200);
  assert.ok(taskStats.json.data.stats.byStatus.overdue > 0);
  assert.ok(taskStats.json.data.stats.byStatus.blocked > 0);
  assert.ok(taskStats.json.data.stats.byPriority.critical > 0);

  const createdTask = await apiReq('POST', '/tasks', {
    token: managerToken,
    body: {
      title: 'Verify automated backup restore',
      description: 'Test staging RDS snapshot recovery',
      assignedTo: '6',
      priority: 'high',
      deadline: new Date(Date.now() + 4 * 86400000).toISOString(),
      estimatedHours: 4
    }
  });
  assert.equal(createdTask.status, 201);
  const newTaskId = createdTask.json.data.task.id;
  const updatedTask = await apiReq('PUT', `/tasks/${newTaskId}`, {
    token: employeeToken,
    body: { status: 'in-progress', progress: 50 }
  });
  assert.equal(updatedTask.status, 200);
  assert.equal(updatedTask.json.data.task.status, 'in-progress');

  // 4. Meetings endpoints
  const [allMeetings, myMeetings, upcoming, invitees] = await Promise.all([
    apiReq('GET', '/meetings', { token: managerToken }),
    apiReq('GET', '/meetings/my-meetings', { token: employeeToken }),
    apiReq('GET', '/meetings/upcoming', { token: employeeToken }),
    apiReq('GET', '/meetings/invitees', { token: managerToken })
  ]);
  assert.equal(allMeetings.status, 200);
  assert.ok(myMeetings.json.data.meetings.length >= 2);
  assert.ok(upcoming.json.data.meetings.length >= 1);
  assert.ok(invitees.json.data.employees.length >= 5);

  // 5. Compliance, Alerts, Notifications, Profile, Audit RBAC
  const [compStatus, alertsRes, notifsRes, profileRes, auditAdmin, auditMgr, auditEmp] = await Promise.all([
    apiReq('GET', '/compliance/my-status', { token: employeeToken }),
    apiReq('GET', '/alerts', { token: adminToken }),
    apiReq('GET', '/notifications/unread-count', { token: employeeToken }),
    apiReq('GET', '/profile/me', { token: employeeToken }),
    apiReq('GET', '/audits', { token: adminToken }),
    apiReq('GET', '/audits', { token: managerToken }),
    apiReq('GET', '/audits', { token: employeeToken })
  ]);
  assert.equal(compStatus.status, 200);
  assert.ok(compStatus.json.data.complianceStatus.pending >= 1);
  assert.equal(alertsRes.status, 200);
  assert.ok(alertsRes.json.data.alerts.length >= 6);
  assert.equal(notifsRes.status, 200);
  assert.ok(notifsRes.json.data.count >= 1);
  assert.equal(profileRes.status, 200);
  assert.equal(auditAdmin.status, 200);
  assert.equal(auditMgr.status, 403);
  assert.equal(auditEmp.status, 403);

  // Employee negative RBAC checks
  const empCreateTask = await apiReq('POST', '/tasks', {
    token: employeeToken,
    body: { title: 'x', description: 'y', assignedTo: '3', deadline: new Date().toISOString() }
  });
  assert.equal(empCreateTask.status, 403);
  const empInterviews = await apiReq('GET', '/interviews', { token: employeeToken });
  assert.equal(empInterviews.status, 403);
});

test('Quick Actions backend endpoints: alert validation, atomic notifications, RBAC, and report exports', async () => {
  // 1. Validation failures on POST /alerts
  const emptyTitle = await apiReq('POST', '/alerts', {
    token: adminToken,
    body: { type: 'OPS_ALERT', title: '   ', message: 'Valid details', severity: 'medium' }
  });
  assert.equal(emptyTitle.status, 400);

  const emptyMessage = await apiReq('POST', '/alerts', {
    token: adminToken,
    body: { type: 'OPS_ALERT', title: 'Valid title', message: '', severity: 'medium' }
  });
  assert.equal(emptyMessage.status, 400);

  const badSeverity = await apiReq('POST', '/alerts', {
    token: adminToken,
    body: { type: 'OPS_ALERT', title: 'Valid title', message: 'Valid details', severity: 'invalid' }
  });
  assert.equal(badSeverity.status, 400);

  // 2. RBAC: Employee cannot create operational alerts or pull compliance report
  const empAlert = await apiReq('POST', '/alerts', {
    token: employeeToken,
    body: { type: 'OPS_ALERT', title: 'Test', message: 'Should fail', severity: 'low' }
  });
  assert.equal(empAlert.status, 403);

  const empCompReport = await apiReq('GET', '/compliance/report', { token: employeeToken });
  assert.equal(empCompReport.status, 403);

  // 3. Successful Quick Action alert creations + atomic notifications across users
  const beforeEmpNotifs = await apiReq('GET', '/notifications', { token: employeeToken });
  const beforeAdminNotifs = await apiReq('GET', '/notifications', { token: adminToken });

  const opsAlert = await apiReq('POST', '/alerts', {
    token: managerToken,
    body: {
      type: 'OPS_ALERT',
      title: 'Quick Action QA Alert',
      message: 'Staging latency spike detected.',
      severity: 'medium',
      priority: 'medium',
      department: 'Engineering',
      metadata: { source: 'quick-action' }
    }
  });
  assert.equal(opsAlert.status, 201);
  assert.equal(opsAlert.json.data.alert.type, 'OPS_ALERT');

  const incident = await apiReq('POST', '/alerts', {
    token: adminToken,
    body: {
      type: 'INCIDENT_REPORT',
      title: 'Quick Action Incident',
      message: 'API gateway 502 rate elevated.',
      severity: 'high',
      priority: 'high',
      department: 'Operations',
      metadata: { source: 'quick-action' }
    }
  });
  assert.equal(incident.status, 201);
  assert.equal(incident.json.data.alert.severity, 'high');

  const announcement = await apiReq('POST', '/alerts', {
    token: managerToken,
    body: {
      type: 'INTERNAL_ANNOUNCEMENT',
      title: 'Quick Action Announcement',
      message: 'Maintenance window Sunday 02:00 UTC.',
      severity: 'low',
      priority: 'low',
      department: 'all',
      metadata: { source: 'quick-action' }
    }
  });
  assert.equal(announcement.status, 201);

  const afterEmpNotifs = await apiReq('GET', '/notifications', { token: employeeToken });
  const afterAdminNotifs = await apiReq('GET', '/notifications', { token: adminToken });
  assert.equal(
    afterEmpNotifs.json.data.notifications.length,
    beforeEmpNotifs.json.data.notifications.length + 3,
    'Employee must receive all 3 alert notifications atomically'
  );
  assert.equal(
    afterAdminNotifs.json.data.notifications.length,
    beforeAdminNotifs.json.data.notifications.length + 3,
    'Admin must receive all 3 alert notifications atomically'
  );

  // 4. Compliance Report export for manager & admin
  const mgrReport = await apiReq('GET', '/compliance/report', { token: managerToken });
  assert.equal(mgrReport.status, 200);
  assert.ok(mgrReport.json.data.report.summary);
  assert.ok(Array.isArray(mgrReport.json.data.report.checklists));

  // 5. Analytics Dashboard export for all roles
  const empAnalytics = await apiReq('GET', '/analytics/dashboard', { token: employeeToken });
  assert.equal(empAnalytics.status, 200);
  assert.ok(empAnalytics.json.data.dashboard.overview);
});
