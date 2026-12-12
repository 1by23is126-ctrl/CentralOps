const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase3-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDataDir;
process.env.AI_PROVIDER = 'openai';
process.env.OPENAI_MODEL = 'gpt-4o';
process.env.AI_TIMEOUT_MS = '5000';
process.env.AI_TOOL_TIMEOUT_MS = '3000';

const seedData = require('../seedDatabase');
const db = require('../utils/dbService');
const { incidentService } = require('../services/incidentService');
const { actionRegistry } = require('../services/ai/actionRegistry');
const app = require('../server');

let appServer;
let appBaseUrl;
let mockLLMServer;
let mockHandler = null;

let adminToken;
let engManagerToken;
let hrManagerToken;
let engEmployeeToken;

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
  return res.json.data.accessToken;
}

test.before(async () => {
  await seedData({ dataDir: tempDataDir });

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
          return mockHandler({ url: req.url, body: parsedBody }, res);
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
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${mockLLMServer.address().port}/v1`;
  process.env.OPENAI_API_KEY = 'sk-test-phase3-secret';

  await new Promise((resolve) => {
    appServer = app.listen(0, '127.0.0.1', resolve);
  });
  appBaseUrl = `http://127.0.0.1:${appServer.address().port}/api`;

  adminToken = await login('arjun.rao@nexoratech.in', 'Nexora@123');
  engManagerToken = await login('rohan.iyer@nexoratech.in', 'Nexora@123');
  engEmployeeToken = await login('ananya.menon@nexoratech.in', 'Nexora@123');
  // Find an HR/Finance or other-dept manager for cross-team isolation checks
  const employees = await db.findAll('employees');
  const otherMgr = employees.find(
    (e) => e.department === 'Human Resources' && /manager|lead/i.test(e.position || '')
  );
  if (otherMgr?.email) {
    hrManagerToken = await login(otherMgr.email, 'Nexora@123');
  }
});

test.after(async () => {
  await Promise.all([
    new Promise((resolve) => appServer.close(resolve)),
    new Promise((resolve) => mockLLMServer.close(resolve))
  ]);
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('Complete incident lifecycle transitions, comments, ownership assignment, escalation, and audit logs', async () => {
  // 1. Create critical incident via /api/incidents
  const createRes = await apiReq('POST', '/incidents', {
    token: engManagerToken,
    body: {
      title: 'Redis Cluster Eviction Spike on Production Queue',
      message: 'Memory pressure triggering webhook worker retries in Engineering.',
      severity: 'high',
      priority: 'high',
      category: 'infrastructure',
      department: 'Engineering',
      assignedTo: '3'
    }
  });
  assert.equal(createRes.status, 201);
  const inc = createRes.json.data.incident;
  assert.equal(inc.lifecycleStatus, 'open');
  assert.equal(inc.assignedTo, '3');
  assert.equal(inc.responsibleManagerId, '2');
  assert.equal(inc.sla.policy.responseHours, 4);
  assert.equal(inc.sla.policy.resolutionHours, 12);
  assert.ok(inc.timeline.length >= 2);

  // 2. Invalid lifecycle transition rejected (open -> reopened invalid)
  const invalidRes = await apiReq('PUT', `/incidents/${inc.id}/status`, {
    token: engManagerToken,
    body: { lifecycleStatus: 'reopened' }
  });
  assert.equal(invalidRes.status, 400);

  // 3. Walk through full valid lifecycle:
  // open -> acknowledged -> investigating -> in-progress -> resolved -> reopened -> in-progress -> closed
  for (const [nextStatus, note] of [
    ['acknowledged', 'On-call acknowledged'],
    ['investigating', 'Checking Redis eviction telemetry'],
    ['in-progress', 'Increasing maxmemory & partitioning queues'],
    ['resolved', 'Latency returned to baseline'],
    ['reopened', 'Secondary replica saw transient eviction'],
    ['in-progress', 'Applying replica config tuning'],
    ['closed', 'Verified stable across 2h soak']
  ]) {
    const tr = await apiReq('PUT', `/incidents/${inc.id}/status`, {
      token: engManagerToken,
      body: { lifecycleStatus: nextStatus, comment: note, resolutionNotes: note }
    });
    assert.equal(tr.status, 200, `Transition to ${nextStatus} should succeed`);
    assert.equal(tr.json.data.incident.lifecycleStatus, nextStatus);
  }

  // Verify reopenedCount, timeline history, and comment history persisted
  const detail = await apiReq('GET', `/incidents/${inc.id}`, { token: engManagerToken });
  assert.equal(detail.status, 200);
  const full = detail.json.data.incident;
  assert.equal(full.reopenedCount, 1);
  assert.equal(full.status, 'resolved');
  assert.ok(full.timeline.length >= 9);
  assert.ok(full.comments.length >= 7);

  // 4. Add comment, reassign to another Engineering engineer (#4 Kabir), and escalate
  const cmtRes = await apiReq('POST', `/incidents/${inc.id}/comments`, {
    token: engManagerToken,
    body: { comment: 'Post-incident review scheduled for Tuesday.' }
  });
  assert.equal(cmtRes.status, 200);

  const assignRes = await apiReq('PUT', `/incidents/${inc.id}/assign`, {
    token: engManagerToken,
    body: { assignedTo: '4' }
  });
  assert.equal(assignRes.status, 200);
  assert.equal(assignRes.json.data.incident.assignedTo, '4');

  // Escalating a closed incident is blocked (400); reopen first before escalating
  const closedEsc = await apiReq('POST', `/incidents/${inc.id}/escalate`, {
    token: engManagerToken,
    body: { reason: 'Blocked while closed', severity: 'critical' }
  });
  assert.equal(closedEsc.status, 400);

  await apiReq('PUT', `/incidents/${inc.id}/status`, {
    token: engManagerToken,
    body: { lifecycleStatus: 'reopened', comment: 'Reopened for SLA escalation review.' }
  });

  const escRes = await apiReq('POST', `/incidents/${inc.id}/escalate`, {
    token: engManagerToken,
    body: { reason: 'Customer SLA clause requires executive sign-off', severity: 'critical' }
  });
  assert.equal(escRes.status, 200);
  assert.equal(escRes.json.data.incident.escalationLevel, 1);
  assert.equal(escRes.json.data.incident.severity, 'critical');
  assert.equal(escRes.json.data.incident.escalationHistory.length, 1);

  const audits = await db.findAll('auditLogs');
  assert.ok(audits.some((a) => a.action === 'INCIDENT_CREATED' && String(a.targetId) === String(inc.id)));
  assert.ok(audits.some((a) => a.action === 'INCIDENT_STATUS_UPDATED' && String(a.targetId) === String(inc.id)));
  assert.ok(audits.some((a) => a.action === 'INCIDENT_ASSIGNED' && String(a.targetId) === String(inc.id)));
  assert.ok(audits.some((a) => a.action === 'INCIDENT_ESCALATED' && String(a.targetId) === String(inc.id)));
});

test('SLA deadline calculation, breach detection, approaching-breach detection, and recurring incident analysis', async () => {
  const nowMs = Date.now();
  // Create breached critical incident
  const breachedRaw = await db.create('alerts', {
    type: 'INCIDENT_REPORT',
    severity: 'critical',
    priority: 'critical',
    category: 'infrastructure',
    operationalArea: 'Engineering',
    department: 'Engineering',
    title: 'Database Connection Pool Exhaustion Node A',
    message: 'Primary DB pool saturated causing 503 errors.',
    assignedTo: '3',
    userId: '3',
    responsibleManagerId: '2',
    status: 'active',
    lifecycleStatus: 'open',
    responseDeadline: new Date(nowMs - 2 * 3600000).toISOString(),
    resolutionDeadline: new Date(nowMs - 1 * 3600000).toISOString(),
    createdAt: new Date(nowMs - 5 * 3600000).toISOString()
  });

  // Create approaching-SLA critical incident + recurring keyword "Connection Pool Exhaustion"
  const approachingRaw = await db.create('alerts', {
    type: 'INCIDENT_REPORT',
    severity: 'critical',
    priority: 'critical',
    category: 'infrastructure',
    operationalArea: 'Engineering',
    department: 'Engineering',
    title: 'Database Connection Pool Exhaustion Node B',
    message: 'Secondary connection pool approaching threshold.',
    assignedTo: '3',
    userId: '3',
    responsibleManagerId: '2',
    status: 'active',
    lifecycleStatus: 'acknowledged',
    firstRespondedAt: new Date(nowMs - 1800000).toISOString(),
    responseDeadline: new Date(nowMs - 600000).toISOString(),
    resolutionDeadline: new Date(nowMs + 25 * 60000).toISOString(), // 25 min remaining -> approaching_breach!
    createdAt: new Date(nowMs - 3.5 * 3600000).toISOString()
  });

  // Check unit SLA evaluator
  const evalBreached = incidentService.evaluateIncidentSLA(breachedRaw, nowMs);
  assert.equal(evalBreached.overallSlaStatus, 'breached');
  assert.equal(evalBreached.isOverdue, true);
  assert.match(evalBreached.resolutionRemainingHuman, /Overdue by/);

  const evalApproaching = incidentService.evaluateIncidentSLA(approachingRaw, nowMs);
  assert.equal(evalApproaching.overallSlaStatus, 'approaching_breach');
  assert.equal(evalApproaching.approachingBreach, true);

  // Check SLA endpoint & recurrence endpoint
  const slaRes = await apiReq('GET', '/incidents/sla?severity=critical', { token: adminToken });
  assert.equal(slaRes.status, 200);
  assert.ok(slaRes.json.data.breached.some((i) => String(i.id) === String(breachedRaw.id)));
  assert.ok(slaRes.json.data.approachingBreach.some((i) => String(i.id) === String(approachingRaw.id)));

  const recRes = await apiReq('GET', '/incidents/recurrence?department=Engineering', { token: engManagerToken });
  assert.equal(recRes.status, 200);
  assert.ok(recRes.json.data.recurringAreas.some((a) => a.area === 'Engineering' && a.count >= 2));
  assert.ok(
    recRes.json.data.recurringPatterns.some((p) => ['database', 'connection', 'exhaustion', 'pool'].includes(p.pattern) && p.count >= 2)
  );
  assert.match(recRes.json.data.neutralityNote, /do not assign individual fault/i);
});

test('Month-over-Month operational intelligence, team productivity, overdue rates, and RBAC data isolation', async () => {
  // Inject explicit previous-month and current-month completed tasks so MoM deltas are deterministic
  const now = new Date();
  const prevMonthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 12, 10, 0, 0)).toISOString();
  const currMonthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 2, 10, 0, 0)).toISOString();
  await db.create('tasks', {
    title: 'Phase3 Previous Month Baseline Deliverable',
    description: 'Completed last month',
    projectName: 'Nexora Flow',
    assignedTo: '3',
    assignedBy: '2',
    priority: 'medium',
    status: 'completed',
    deadline: prevMonthDate,
    estimatedHours: 6,
    createdAt: prevMonthDate,
    updatedAt: prevMonthDate
  });
  await db.create('tasks', {
    title: 'Phase3 Current Month Deliverable',
    description: 'Completed this month',
    projectName: 'Nexora Flow',
    assignedTo: '3',
    assignedBy: '2',
    priority: 'high',
    status: 'completed',
    deadline: currMonthDate,
    estimatedHours: 8,
    createdAt: currMonthDate,
    updatedAt: currMonthDate
  });

  // 1. Admin BI summary checks MoM, Team Productivity, Incident Analytics, Risks, and Meeting attendance note
  const adminBiRes = await apiReq('GET', '/ai/analytics/bi', { token: adminToken });
  assert.equal(adminBiRes.status, 200);
  const bi = adminBiRes.json.data;
  assert.ok(bi.calculatedMetrics.monthOverMonth.dateRanges.currentMonth.start);
  assert.ok(bi.calculatedMetrics.monthOverMonth.dateRanges.previousMonth.start);
  assert.ok(bi.calculatedMetrics.monthOverMonth.metrics.tasksCompleted.current >= 1);
  assert.ok(bi.calculatedMetrics.monthOverMonth.metrics.tasksCompleted.previous >= 1);
  assert.ok(bi.calculatedMetrics.teamProductivity.length >= 2);
  assert.ok(bi.calculatedMetrics.topPerformingTeam);
  assert.ok(bi.calculatedMetrics.highestOverdueTeam);
  assert.equal(typeof bi.calculatedMetrics.highestOverdueTeam.overdueRate, 'number');
  assert.equal(bi.calculatedMetrics.meetingInsights.attendanceDataAvailable, false);
  assert.match(bi.calculatedMetrics.meetingInsights.attendanceNote, /attendance/i);

  // 2. RBAC & Scope Isolation:
  // Employee cannot create/assign/escalate incidents or view recurrence or team productivity
  assert.equal(
    (
      await apiReq('POST', '/incidents', {
        token: engEmployeeToken,
        body: { title: 'Unauth Incident', message: 'Blocked' }
      })
    ).status,
    403
  );
  assert.equal(
    (await apiReq('GET', '/incidents/recurrence', { token: engEmployeeToken })).status,
    403
  );

  // Manager cannot assign an Engineering incident to an HR employee outside their team
  const employees = await db.findAll('employees');
  const hrEmp = employees.find((e) => e.department === 'Human Resources' && e.status === 'active');
  const engIncidents = await apiReq('GET', '/incidents?department=Engineering', { token: engManagerToken });
  assert.equal(engIncidents.status, 200);
  if (hrEmp && engIncidents.json.data.incidents.length > 0) {
    const targetId = engIncidents.json.data.incidents[0].id;
    const crossAssign = await apiReq('PUT', `/incidents/${targetId}/assign`, {
      token: engManagerToken,
      body: { assignedTo: String(hrEmp.userId) }
    });
    assert.equal(crossAssign.status, 403);
  }

  // Cross-department manager cannot access Engineering private incident
  if (hrManagerToken && engIncidents.json.data.incidents.length > 0) {
    const engId = engIncidents.json.data.incidents[0].id;
    const crossRead = await apiReq('GET', `/incidents/${engId}`, { token: hrManagerToken });
    assert.equal(crossRead.status, 403);
  }

  // Employee scope in AI BI shows personal scope only (not organization-wide counts)
  const empBiRes = await apiReq('GET', '/ai/analytics/bi', { token: engEmployeeToken });
  assert.equal(empBiRes.status, 200);
  assert.equal(empBiRes.json.data.scope, 'personal');
  assert.equal(empBiRes.json.data.calculatedMetrics.headcount, 1);
});

test('Multi-step AI workflow inspects critical approaching-SLA incidents, confirms manager notifications, and handles failure/timeout', async () => {
  // 1. Admin runs multi-step OpenAI workflow:
  // "Find all critical incidents approaching SLA deadlines and notify responsible managers."
  let turn = 0;
  mockHandler = (req, res) => {
    turn += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (turn === 1) {
      return res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_sla_1',
                    type: 'function',
                    function: { name: 'inspect_incident_sla', arguments: JSON.stringify({ severity: 'critical' }) }
                  }
                ]
              }
            }
          ]
        })
      );
    }
    if (turn === 2) {
      const toolMsgs = req.body.messages.filter((m) => m.role === 'tool');
      assert.equal(toolMsgs.length, 1);
      const slaPayload = JSON.parse(toolMsgs[0].content);
      assert.equal(slaPayload.status, 'succeeded');
      const atRiskList = [...(slaPayload.data.breached || []), ...(slaPayload.data.approachingBreach || [])];
      assert.ok(atRiskList.length >= 1);
      const mgrIds = Array.from(new Set(atRiskList.map((i) => i.responsibleManagerId).filter(Boolean)));
      assert.ok(mgrIds.length >= 1);

      return res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_notify_mgrs',
                    type: 'function',
                    function: {
                      name: 'notify_users',
                      arguments: JSON.stringify({
                        userIds: mgrIds,
                        title: 'Critical Incident SLA Escalation Alert',
                        message: `${atRiskList.length} critical incident(s) require immediate SLA review.`
                      })
                    }
                  }
                ]
              }
            }
          ]
        })
      );
    }
    return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Done' } }] }));
  };

  const beforeNotifs = (await db.findAll('notifications')).length;
  const chatRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Find all critical incidents that are approaching their SLA deadlines and notify the responsible managers.' }
  });
  assert.equal(chatRes.status, 200);
  assert.equal(turn, 2);
  const pending = chatRes.json.data.message.pendingAction;
  assert.ok(pending);
  assert.equal(pending.toolName, 'notify_users');
  assert.equal((await db.findAll('notifications')).length, beforeNotifs, 'Notifications NOT sent prior to confirmation');

  const confirmRes = await apiReq('POST', '/ai/actions/confirm', {
    token: adminToken,
    body: {
      conversationId: chatRes.json.data.conversation.id,
      confirmationId: pending.confirmationId
    }
  });
  assert.equal(confirmRes.status, 200);
  assert.ok((await db.findAll('notifications')).length > beforeNotifs);

  // 2. Employee RBAC blocks unauthorized incident escalation via AI prompt
  mockHandler = (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'call_emp_esc', type: 'function', function: { name: 'escalate_incident', arguments: JSON.stringify({ incidentId: '1' }) } }]
            }
          }
        ]
      })
    );
  };
  const empAiRes = await apiReq('POST', '/ai/chat', {
    token: engEmployeeToken,
    body: { message: 'Escalate incident #1 immediately to critical.' }
  });
  assert.equal(empAiRes.status, 200);
  assert.equal(empAiRes.json.data.message.intent, 'rbac_boundary');
  assert.equal(empAiRes.json.data.message.pendingAction, undefined);

  // 3. Deterministic MoM analytical comparison query succeeds accurately
  const momAiRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Compare our operational performance this month against last month.' }
  });
  assert.equal(momAiRes.status, 200);
  assert.match(momAiRes.json.data.message.content, /Month-over-Month/i);
  assert.match(momAiRes.json.data.message.content, /Methodology/i);

  // 4. Slow incident query timeout protection (504 EXECUTION_TIMEOUT)
  actionRegistry.registerTool({
    name: 'test_p3_slow_sla',
    module: 'incidents',
    label: 'Slow SLA Scanner',
    allowedRoles: ['admin'],
    kind: 'query',
    requiresConfirmation: false,
    timeoutMs: 50,
    async execute() {
      await new Promise((r) => setTimeout(r, 200));
      return { message: 'late' };
    }
  });
  await assert.rejects(
    () => actionRegistry.executeStep({ toolName: 'test_p3_slow_sla', args: {} }, { user: { id: '1', name: 'Arjun', role: 'admin' } }),
    (err) => err.statusCode === 504 && err.code === 'EXECUTION_TIMEOUT'
  );
});

test('Hardening Audit: Direct REST RBAC, restricted incidents, SLA reopen history, and local-engine SLA notification workflow', async () => {
  // Find another Engineering employee (#4 Kabir Sethi) and an HR/other-dept incident
  const employees = await db.findAll('employees');
  const otherEngEmp = employees.find((e) => e.department === 'Engineering' && String(e.userId) !== '3' && String(e.userId) !== '2');
  assert.ok(otherEngEmp);

  // Create incident assigned to otherEngEmp (not #3 Ananya) + restricted Engineering incident + HR incident
  const otherEngInc = (
    await apiReq('POST', '/incidents', {
      token: engManagerToken,
      body: {
        title: 'API Rate Limiter Edge Timeout',
        message: 'Assigned strictly to peer engineer.',
        severity: 'high',
        department: 'Engineering',
        assignedTo: String(otherEngEmp.userId)
      }
    })
  ).json.data.incident;

  const restrictedEngInc = (
    await apiReq('POST', '/incidents', {
      token: engManagerToken,
      body: {
        title: 'Security Token Rotation Audit',
        message: 'Restricted management-only Engineering incident.',
        severity: 'critical',
        department: 'Engineering',
        restricted: true
      }
    })
  ).json.data.incident;

  // Ananya's own incident (#3)
  const ownEngInc = (
    await apiReq('POST', '/incidents', {
      token: engManagerToken,
      body: {
        title: 'Webhook Worker Retry Surge',
        message: 'Assigned to Ananya Menon (#3).',
        severity: 'high',
        department: 'Engineering',
        assignedTo: '3'
      }
    })
  ).json.data.incident;

  // 1. Direct REST RBAC checks for Employee (#3 Ananya)
  // Allowed on own assigned incident: read, acknowledge, comment
  assert.equal((await apiReq('GET', `/incidents/${ownEngInc.id}`, { token: engEmployeeToken })).status, 200);
  assert.equal(
    (await apiReq('PUT', `/incidents/${ownEngInc.id}/status`, { token: engEmployeeToken, body: { lifecycleStatus: 'acknowledged' } })).status,
    200
  );
  assert.equal(
    (await apiReq('POST', `/incidents/${ownEngInc.id}/comments`, { token: engEmployeeToken, body: { comment: 'Investigating logs.' } })).status,
    200
  );
  // Employee cannot resolve/close/reopen/assign/escalate own incident
  assert.equal(
    (await apiReq('PUT', `/incidents/${ownEngInc.id}/status`, { token: engEmployeeToken, body: { lifecycleStatus: 'resolved' } })).status,
    403
  );
  assert.equal((await apiReq('PUT', `/incidents/${ownEngInc.id}/assign`, { token: engEmployeeToken, body: { assignedTo: '3' } })).status, 403);
  assert.equal((await apiReq('POST', `/incidents/${ownEngInc.id}/escalate`, { token: engEmployeeToken, body: { reason: 'Self' } })).status, 403);

  // Employee CANNOT access, update, comment, or acknowledge peer's incident or restricted incident
  for (const blockedId of [otherEngInc.id, restrictedEngInc.id]) {
    assert.equal((await apiReq('GET', `/incidents/${blockedId}`, { token: engEmployeeToken })).status, 403);
    assert.equal(
      (await apiReq('PUT', `/incidents/${blockedId}/status`, { token: engEmployeeToken, body: { lifecycleStatus: 'acknowledged' } })).status,
      403
    );
    assert.equal(
      (await apiReq('POST', `/incidents/${blockedId}/comments`, { token: engEmployeeToken, body: { comment: 'Bypass attempt' } })).status,
      403
    );
    assert.equal((await apiReq('PUT', `/alerts/${blockedId}/acknowledge`, { token: engEmployeeToken })).status, 403);
  }

  // Manager CANNOT create incidents in unauthorized department or resolve/access other-department incidents via /incidents or /alerts
  if (hrManagerToken) {
    assert.equal(
      (
        await apiReq('POST', '/incidents', {
          token: hrManagerToken,
          body: { title: 'Cross-Dept Creation', message: 'Should block', department: 'Engineering' }
        })
      ).status,
      403
    );
    assert.equal((await apiReq('GET', `/incidents/${restrictedEngInc.id}`, { token: hrManagerToken })).status, 403);
    assert.equal((await apiReq('PUT', `/incidents/${restrictedEngInc.id}/status`, { token: hrManagerToken, body: { lifecycleStatus: 'acknowledged' } })).status, 403);
    assert.equal((await apiReq('PUT', `/alerts/${restrictedEngInc.id}/resolve`, { token: hrManagerToken })).status, 403);
    assert.equal((await apiReq('POST', `/incidents/${restrictedEngInc.id}/escalate`, { token: hrManagerToken, body: {} })).status, 403);
  }

  // 2. SLA correctness across reassignment + repeated reopening + invalid transitions
  const origResDeadline = ownEngInc.sla.resolutionDeadline;
  const origRespDeadline = ownEngInc.sla.responseDeadline;
  const reassigned = await apiReq('PUT', `/incidents/${ownEngInc.id}/assign`, {
    token: engManagerToken,
    body: { assignedTo: String(otherEngEmp.userId) }
  });
  assert.equal(reassigned.status, 200);
  assert.equal(reassigned.json.data.incident.sla.resolutionDeadline, origResDeadline);
  assert.equal(reassigned.json.data.incident.sla.responseDeadline, origRespDeadline);
  assert.ok(reassigned.json.data.incident.sla.firstRespondedAt);

  // Backdate resolutionDeadline to simulate resolution breach prior to resolve + repeated reopen
  await db.update('alerts', ownEngInc.id, { resolutionDeadline: new Date(Date.now() - 60000).toISOString() });

  // Invalid transition: open/acknowledged -> closed -> resolved invalid check
  const res1 = await apiReq('PUT', `/incidents/${ownEngInc.id}/status`, {
    token: engManagerToken,
    body: { lifecycleStatus: 'resolved', resolutionNotes: 'First fix' }
  });
  assert.equal(res1.status, 200);
  const firstResolvedAt = res1.json.data.incident.sla.firstResolvedAt;
  assert.ok(firstResolvedAt);
  assert.equal(res1.json.data.incident.sla.hadPriorResolutionBreach, true);

  // Invalid: resolved -> in-progress must fail
  assert.equal(
    (await apiReq('PUT', `/incidents/${ownEngInc.id}/status`, { token: engManagerToken, body: { lifecycleStatus: 'in-progress' } })).status,
    400
  );

  // Reopen #1 -> resolve #2 -> reopen #2
  const reop1 = await apiReq('PUT', `/incidents/${ownEngInc.id}/status`, { token: engManagerToken, body: { lifecycleStatus: 'reopened' } });
  assert.equal(reop1.status, 200);
  assert.equal(reop1.json.data.incident.sla.firstResolvedAt, firstResolvedAt, 'Reopen preserves firstResolvedAt');
  assert.equal(reop1.json.data.incident.sla.hadPriorResolutionBreach, true, 'Reopen preserves prior breach flag');

  const res2 = await apiReq('PUT', `/incidents/${ownEngInc.id}/status`, { token: engManagerToken, body: { lifecycleStatus: 'closed' } });
  assert.equal(res2.status, 200);
  assert.equal(res2.json.data.incident.sla.firstResolvedAt, firstResolvedAt);

  // Invalid: closed -> resolved must fail
  assert.equal(
    (await apiReq('PUT', `/incidents/${ownEngInc.id}/status`, { token: engManagerToken, body: { lifecycleStatus: 'resolved' } })).status,
    400
  );

  const reop2 = await apiReq('PUT', `/incidents/${ownEngInc.id}/status`, { token: engManagerToken, body: { lifecycleStatus: 'reopened' } });
  assert.equal(reop2.status, 200);
  const sla2 = reop2.json.data.incident.sla;
  assert.equal(sla2.reopenedCount, 2);
  assert.equal(sla2.firstResolvedAt, firstResolvedAt);
  assert.ok(sla2.firstRespondedAt);
  assert.ok(sla2.slaHistory.length >= 4);
  assert.equal(sla2.hadPriorResolutionBreach, true);

  // Audit check includes INCIDENT_COMMENT_ADDED
  const audits = await db.findAll('auditLogs');
  assert.ok(audits.some((a) => a.action === 'INCIDENT_COMMENT_ADDED' && String(a.targetId) === String(ownEngInc.id)));

  // 3. Multi-step SLA notification workflow in local-engine mode + single-delivery idempotency check
  const prevProvider = process.env.AI_PROVIDER;
  process.env.AI_PROVIDER = 'local-engine';
  try {
    const beforeNotifs = (await db.findAll('notifications')).length;
    const localStep = await apiReq('POST', '/ai/chat', {
      token: adminToken,
      body: { message: 'Find all critical incidents that are approaching their SLA deadlines and notify the responsible managers.' }
    });
    assert.equal(localStep.status, 200);
    const localPending = localStep.json.data.message.pendingAction;
    assert.ok(localPending, 'Local-engine mode should propose confirmation card');
    assert.equal(localPending.toolName, 'notify_users');
    assert.ok(localPending.args.userIds.length >= 1);
    assert.equal((await db.findAll('notifications')).length, beforeNotifs, 'No notification sent prior to confirmation');

    const conf1 = await apiReq('POST', '/ai/actions/confirm', {
      token: adminToken,
      body: { conversationId: localStep.json.data.conversation.id, confirmationId: localPending.confirmationId }
    });
    assert.equal(conf1.status, 200);
    const afterConf1Count = (await db.findAll('notifications')).length;
    assert.equal(afterConf1Count, beforeNotifs + localPending.args.userIds.length, 'Notifications delivered once per recipient');

    // Replay same confirmationId -> 404 & no duplicate notifications
    const confReplay = await apiReq('POST', '/ai/actions/confirm', {
      token: adminToken,
      body: { conversationId: localStep.json.data.conversation.id, confirmationId: localPending.confirmationId }
    });
    assert.equal(confReplay.status, 404);
    assert.equal((await db.findAll('notifications')).length, afterConf1Count);
  } finally {
    process.env.AI_PROVIDER = prevProvider;
  }
});

test('Hardening Audit: Analytics raw math verification, partial-month label, zero-denominator safety, and compliance isolation', async () => {
  const intelSvc = require('../services/ai/intelligenceService');

  // 1. Verify raw DB percentages match getBusinessIntelligence exactly for Admin
  const [rawTasks, rawTeams, rawCompliance, adminBi] = await Promise.all([
    db.findAll('tasks'),
    db.findAll('teams'),
    db.findAll('compliance'),
    intelSvc.getBusinessIntelligence({ id: '1', name: 'Arjun', role: 'admin' }, { asOfDate: '2026-12-12T10:00:00.000Z' })
  ]);

  const expectedTotal = rawTasks.length;
  const expectedCompleted = rawTasks.filter((t) => t.status === 'completed').length;
  const expectedCompletionPct = expectedTotal > 0 ? Math.round((expectedCompleted / expectedTotal) * 100) : 0;
  assert.equal(adminBi.calculatedMetrics.totalTasks, expectedTotal);
  assert.equal(adminBi.calculatedMetrics.completedTasks, expectedCompleted);
  assert.equal(adminBi.calculatedMetrics.completionRate, expectedCompletionPct);

  // Verify partial-month labeling on 2026-12-12 vs full-month on 2026-12-31
  assert.equal(adminBi.calculatedMetrics.monthOverMonth.isPartialMonth, true);
  assert.equal(adminBi.calculatedMetrics.monthOverMonth.comparisonBasis, 'partial_month_to_date_vs_full_month');
  assert.equal(adminBi.calculatedMetrics.monthOverMonth.dateRanges.currentMonth.end, '2026-12-12');
  assert.equal(adminBi.calculatedMetrics.monthOverMonth.dateRanges.previousMonth.start, '2026-11-01');
  assert.equal(adminBi.calculatedMetrics.monthOverMonth.dateRanges.previousMonth.end, '2026-11-30');
  assert.match(adminBi.calculatedMetrics.monthOverMonth.partialMonthNotice, /partial-month comparison/i);

  const fullMonthBi = await intelSvc.getBusinessIntelligence(
    { id: '1', name: 'Arjun', role: 'admin' },
    { asOfDate: '2026-12-31T23:59:59.000Z' }
  );
  assert.equal(fullMonthBi.calculatedMetrics.monthOverMonth.isPartialMonth, false);
  assert.equal(fullMonthBi.calculatedMetrics.monthOverMonth.comparisonBasis, 'full_calendar_months');

  // Verify team completion & overdue rates match raw DB math
  for (const tp of adminBi.calculatedMetrics.teamProductivity) {
    const team = rawTeams.find((t) => String(t.id) === String(tp.teamId));
    assert.ok(team);
    const members = new Set([...(team.managerId ? [String(team.managerId)] : []), ...(team.members || []).map((m) => String(m.userId))]);
    const tTasks = rawTasks.filter((t) => members.has(String(t.assignedTo)));
    const expectedTeamComp = tTasks.length > 0 ? Math.round((tTasks.filter((t) => t.status === 'completed').length / tTasks.length) * 100) : 0;
    assert.equal(tp.totalTasks, tTasks.length);
    assert.equal(tp.completionRate, expectedTeamComp);
  }

  // 2. Zero-denominator safety on completely empty preloaded dataset
  const emptyBi = await intelSvc.getBusinessIntelligence(
    { id: '1', name: 'Arjun', role: 'admin' },
    {},
    {
      scope: 'organization',
      employees: [],
      departments: [],
      projects: [],
      teams: [],
      tasks: [],
      meetings: [],
      compliance: rawCompliance,
      interviews: [],
      alerts: [],
      notifications: [],
      employeeNameByUserId: new Map()
    }
  );
  assert.equal(emptyBi.calculatedMetrics.completionRate, 0);
  assert.equal(emptyBi.calculatedMetrics.complianceRate, 0);
  assert.equal(emptyBi.calculatedMetrics.monthOverMonth.metrics.taskCompletionRate.current, 0);
  assert.ok(!Number.isNaN(emptyBi.calculatedMetrics.completionRate));
  assert.ok(!Number.isNaN(emptyBi.calculatedMetrics.complianceRate));
  assert.ok(!emptyBi.aiInterpretations.executiveSummary.includes('leads department task completion'));

  // 3. Manager compliance rate excludes cross-department acknowledgments
  const mgrBi = await intelSvc.getBusinessIntelligence(
    { id: '2', name: 'Rohan Iyer', role: 'manager' },
    {},
    {
      scope: 'team',
      employees: [{ userId: '3', name: 'Ananya Menon', department: 'Engineering', position: 'Engineer', status: 'active' }],
      departments: [{ name: 'Engineering' }],
      projects: [],
      teams: [{ id: 't1', name: 'Eng Core', department: 'Engineering', managerId: '2', members: [{ userId: '3' }] }],
      tasks: [],
      meetings: [],
      compliance: [{ id: 'c1', requiresAcknowledgment: true, acknowledgedBy: ['99', '100', '101'] }],
      interviews: [],
      alerts: [],
      notifications: [],
      employeeNameByUserId: new Map([['3', 'Ananya Menon']])
    }
  );
  assert.equal(mgrBi.calculatedMetrics.complianceRate, 0, 'Cross-dept acknowledgments must not inflate manager compliance');
});
