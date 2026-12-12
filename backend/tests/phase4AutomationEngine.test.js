const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase4-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDataDir;
process.env.AI_PROVIDER = 'local-engine';
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';

const seedData = require('../seedDatabase');
const db = require('../utils/dbService');
const app = require('../server');
const { automationStore, COLLECTIONS } = require('../services/automation/automationStore');
const {
  ACTION_REGISTRY,
  computeNextRunAt,
  matchesCronAtMs,
  getZonedParts
} = require('../services/automation/automationRegistry');
const { automationEngine } = require('../services/automation/automationEngine');
const automationScheduler = require('../services/automation/automationScheduler');
const automationOutbox = require('../services/automation/automationOutbox');

let server;
let baseUrl;
let adminToken;
let engManagerToken;
let hrManagerToken;
let engEmployeeToken;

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
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;

  adminToken = await login('arjun.rao@nexoratech.in', 'Nexora@123'); // id=1
  engManagerToken = await login('rohan.iyer@nexoratech.in', 'Nexora@123'); // id=2
  engEmployeeToken = await login('ananya.menon@nexoratech.in', 'Nexora@123'); // id=3
  const employees = await db.findAll('employees');
  const hrMgr = employees.find((e) => e.department === 'Human Resources' && /manager|lead/i.test(e.position || ''));
  if (hrMgr?.email) {
    hrManagerToken = await login(hrMgr.email, 'Nexora@123');
  }
});

test.after(async () => {
  automationScheduler.stop();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('Schema validation, timezone/cron scheduling, RBAC creation scope, and cross-department isolation', async () => {
  // 1. Timezone & Cron edge cases (Asia/Kolkata IST +05:30 vs UTC vs America/New_York)
  const utcBase = Date.parse('2026-12-12T03:29:00.000Z'); // 08:59 IST
  const nextIst = computeNextRunAt({ dailyAt: '09:00' }, 'Asia/Kolkata', utcBase);
  assert.equal(nextIst, '2026-12-12T03:30:00.000Z'); // 09:00 IST == 03:30 UTC
  assert.equal(matchesCronAtMs('30 3 12 12 *', Date.parse('2026-12-12T03:30:00.000Z'), 'UTC'), true);
  assert.equal(getZonedParts(Date.parse('2026-12-12T04:00:00.000Z'), 'America/New_York').dateStr, '2026-12-11');

  // 2. Malformed & unauthorized rules rejected cleanly
  const badTz = await apiReq('POST', '/automations', {
    token: adminToken,
    body: {
      name: 'Bad Timezone',
      triggerType: 'scheduled',
      triggerConfig: { dailyAt: '09:00' },
      timezone: 'Invalid/Zone_XYZ',
      actions: [{ type: 'notify_managers' }]
    }
  });
  assert.equal(badTz.status, 400);

  const badAction = await apiReq('POST', '/automations', {
    token: adminToken,
    body: {
      name: 'Arbitrary Eval Attempt',
      triggerType: 'threshold',
      triggerConfig: { metric: 'sla_approaching' },
      actions: [{ type: 'eval_arbitrary_code' }]
    }
  });
  assert.equal(badAction.status, 400);

  const badCron = await apiReq('POST', '/automations', {
    token: adminToken,
    body: {
      name: 'Invalid Cron',
      triggerType: 'scheduled',
      triggerConfig: { cronExpression: '99 99 *' },
      actions: [{ type: 'notify_managers' }]
    }
  });
  assert.equal(badCron.status, 400);

  // 3. Employee RBAC cannot create/list/inspect/toggle rules
  assert.equal((await apiReq('GET', '/automations', { token: engEmployeeToken })).status, 403);
  assert.equal(
    (
      await apiReq('POST', '/automations', {
        token: engEmployeeToken,
        body: {
          name: 'Employee Org Rule',
          triggerType: 'threshold',
          triggerConfig: { metric: 'sla_approaching' },
          actions: [{ type: 'notify_managers' }]
        }
      })
    ).status,
    403
  );

  // 4. Manager cannot create organization-wide rules or target another department
  assert.equal(
    (
      await apiReq('POST', '/automations', {
        token: engManagerToken,
        body: {
          name: 'Org-Wide Escalation Attempt',
          scope: 'organization',
          triggerType: 'threshold',
          triggerConfig: { metric: 'sla_approaching' },
          actions: [{ type: 'notify_managers' }]
        }
      })
    ).status,
    403
  );
  assert.equal(
    (
      await apiReq('POST', '/automations', {
        token: engManagerToken,
        body: {
          name: 'Cross-Dept HR Rule Attempt',
          scope: 'department',
          department: 'Human Resources',
          triggerType: 'threshold',
          triggerConfig: { metric: 'overdue_tasks' },
          actions: [{ type: 'notify_managers' }]
        }
      })
    ).status,
    403
  );

  // Valid department-scoped manager rule succeeds, invisible to other department manager
  const mgrRuleRes = await apiReq('POST', '/automations', {
    token: engManagerToken,
    body: {
      name: 'Eng SLA Alert',
      scope: 'department',
      department: 'Engineering',
      triggerType: 'threshold',
      triggerConfig: { metric: 'sla_approaching' },
      conditions: { severity: ['critical'] },
      actions: [{ type: 'notify_managers' }]
    }
  });
  assert.equal(mgrRuleRes.status, 201);
  const mgrRuleId = mgrRuleRes.json.data.rule.id;

  if (hrManagerToken) {
    assert.equal((await apiReq('GET', `/automations/${mgrRuleId}`, { token: hrManagerToken })).status, 403);
    assert.equal((await apiReq('PUT', `/automations/${mgrRuleId}/toggle`, { token: hrManagerToken, body: { enabled: false } })).status, 403);
  }
});

test('All 6 initial automations execute with atomic claim, concurrent tick locking, duplicate prevention, and escalation safety', async () => {
  const nowMs = Date.now();

  // Seed incident approaching SLA + resolved incident + overdue task + upcoming task + recurring incident area
  const approachingCrit = await db.create('alerts', {
    type: 'INCIDENT_REPORT',
    severity: 'critical',
    priority: 'critical',
    category: 'infrastructure',
    operationalArea: 'Platform Core',
    department: 'Engineering',
    title: 'Auth Gateway Latency Approaching SLA',
    message: 'Latency approaching critical SLA.',
    assignedTo: '3',
    userId: '3',
    responsibleManagerId: '2',
    status: 'active',
    lifecycleStatus: 'acknowledged',
    firstRespondedAt: new Date(nowMs - 600000).toISOString(),
    responseDeadline: new Date(nowMs - 300000).toISOString(),
    resolutionDeadline: new Date(nowMs + 20 * 60000).toISOString(),
    createdAt: new Date(nowMs - 3 * 3600000).toISOString()
  });

  // Resolved incident that previously breached SLA (must NEVER be escalated!)
  const resolvedBreached = await db.create('alerts', {
    type: 'INCIDENT_REPORT',
    severity: 'critical',
    priority: 'critical',
    category: 'infrastructure',
    operationalArea: 'Platform Core',
    department: 'Engineering',
    title: 'Resolved Critical Cache Outage',
    message: 'Already resolved prior to escalation.',
    assignedTo: '3',
    userId: '3',
    responsibleManagerId: '2',
    status: 'resolved',
    lifecycleStatus: 'resolved',
    resolvedAt: new Date(nowMs - 60000).toISOString(),
    responseDeadline: new Date(nowMs - 7200000).toISOString(),
    resolutionDeadline: new Date(nowMs - 3600000).toISOString(),
    createdAt: new Date(nowMs - 10800000).toISOString()
  });

  // Upcoming task due in 12h + overdue high task
  await db.create('tasks', {
    title: 'Phase4 Urgent Deliverable Due in 12h',
    description: 'Due within 24h window',
    projectName: 'Nexora Flow',
    assignedTo: '3',
    assignedBy: '2',
    priority: 'high',
    status: 'in-progress',
    deadline: new Date(nowMs + 12 * 3600000).toISOString(),
    createdAt: new Date(nowMs - 3600000).toISOString(),
    updatedAt: new Date(nowMs - 3600000).toISOString()
  });
  await db.create('tasks', {
    title: 'Phase4 Overdue High Priority Audit',
    description: 'Already past deadline',
    projectName: 'Nexora Flow',
    assignedTo: '3',
    assignedBy: '2',
    priority: 'high',
    status: 'overdue',
    deadline: new Date(nowMs - 3 * 3600000).toISOString(),
    createdAt: new Date(nowMs - 48 * 3600000).toISOString(),
    updatedAt: new Date(nowMs - 24 * 3600000).toISOString()
  });

  // 1. Concurrent scheduler ticks attempting to claim the SAME rule simultaneously -> only 1 runs!
  const beforeNotifs = (await db.findAll('notifications')).length;
  const dueTime = new Date(nowMs - 1000).toISOString();
  const concurrentRule = await apiReq('POST', '/automations', {
    token: adminToken,
    body: {
      name: 'Concurrent SLA Notify Test',
      triggerType: 'threshold',
      triggerConfig: { metric: 'sla_approaching', pollIntervalMinutes: 5 },
      conditions: { severity: ['critical'] },
      actions: [{ type: 'notify_managers', config: { title: 'SLA Warning Concurrent' } }],
      dedupeWindowMinutes: 60
    }
  });
  const cRuleId = concurrentRule.json.data.rule.id;
  await automationStore.updateRule(cRuleId, { nextRunAt: dueTime });

  const [cycleA, cycleB] = await Promise.all([
    automationEngine.runScheduledAndThresholdCycle({ nowMs }),
    automationEngine.runScheduledAndThresholdCycle({ nowMs })
  ]);
  const allOutcomes = [...cycleA.executed, ...cycleB.executed].filter((r) => String(r.ruleId) === String(cRuleId));
  assert.equal(allOutcomes.filter((r) => r.status === 'succeeded').length, 1, 'Exactly one concurrent execution succeeds');
  assert.equal(allOutcomes.filter((r) => r.status === 'skipped').length, 1, 'Duplicate concurrent claim is skipped');

  // Re-running within same dedupe window is idempotently skipped (notifications not duplicated)
  await automationStore.updateRule(cRuleId, { nextRunAt: dueTime });
  const repeatCycle = await automationEngine.runScheduledAndThresholdCycle({ nowMs });
  const repeatOut = repeatCycle.executed.find((r) => String(r.ruleId) === String(cRuleId));
  assert.equal(repeatOut.status, 'skipped');
  assert.equal(repeatOut.reason, 'duplicate_idempotency_key');
  assert.ok((await db.findAll('notifications')).length > beforeNotifs);

  // Overlapping scheduler tick lock guard in AutomationScheduler
  const slowOrig = ACTION_REGISTRY.notify_managers.execute;
  let tickOverlapRes;
  ACTION_REGISTRY.notify_managers.execute = async (ctx) => {
    tickOverlapRes = await automationScheduler.tick({ nowMs });
    return slowOrig(ctx);
  };
  try {
    const schedRule = await apiReq('POST', '/automations', {
      token: adminToken,
      body: {
        name: 'Overdue Task Notify Rule',
        triggerType: 'threshold',
        triggerConfig: { metric: 'overdue_tasks' },
        conditions: { priority: ['high'] },
        actions: [{ type: 'notify_managers' }]
      }
    });
    await automationStore.updateRule(schedRule.json.data.rule.id, { nextRunAt: dueTime });
    await automationScheduler.tick({ nowMs });
    assert.equal(tickOverlapRes?.reason, 'overlapping_tick_prevented');
  } finally {
    ACTION_REGISTRY.notify_managers.execute = slowOrig;
  }

  // 2. Test upcoming deadline assignee notify + recurring incidents notify + scheduled summary
  const dueSoonRule = (
    await apiReq('POST', '/automations', {
      token: adminToken,
      body: {
        name: 'Upcoming Deadline Reminder Rule',
        triggerType: 'threshold',
        triggerConfig: { metric: 'upcoming_task_deadlines', hoursUntilDeadline: 24 },
        conditions: { hoursUntilDeadline: 24 },
        actions: [{ type: 'notify_assignees' }]
      }
    })
  ).json.data.rule;
  const upcomingRun = await automationEngine.executeRule(dueSoonRule, { nowMs });
  assert.equal(upcomingRun.status, 'succeeded');
  assert.ok(upcomingRun.actionResults[0].notifiedUserIds.includes('3'));

  const recRule = (
    await apiReq('POST', '/automations', {
      token: adminToken,
      body: {
        name: 'Recurring Incident Cluster Alert',
        triggerType: 'threshold',
        triggerConfig: { metric: 'recurring_incidents', minOccurrences: 2 },
        conditions: { minOccurrences: 2 },
        actions: [{ type: 'notify_managers' }]
      }
    })
  ).json.data.rule;
  const recRun = await automationEngine.executeRule(recRule, { nowMs });
  assert.equal(recRun.status, 'succeeded');

  const summaryRule = (
    await apiReq('POST', '/automations', {
      token: adminToken,
      body: {
        name: 'Daily Ops Summary',
        triggerType: 'scheduled',
        triggerConfig: { dailyAt: '09:00' },
        timezone: 'Asia/Kolkata',
        actions: [{ type: 'generate_operational_summary', config: { reportType: 'executive_summary' } }]
      }
    })
  ).json.data.rule;
  const sumRun = await automationEngine.executeRule(summaryRule, { nowMs, scheduleDueMs: nowMs });
  assert.equal(sumRun.status, 'succeeded');
  assert.equal(sumRun.actionResults[0].reportType, 'executive_summary');

  // 3. Escalation safety: resolved incident never escalated & repeated same-level escalation prevented
  const liveAdmin = { id: '1', name: 'Arjun', role: 'admin' };
  const escResolvedRes = await ACTION_REGISTRY.escalate_incident.execute({
    actionConfig: { reason: 'Should skip resolved' },
    rule: { id: 'r-esc-safe', name: 'Safe Escalation' },
    targets: [{ targetType: 'incident', targetId: String(resolvedBreached.id), record: resolvedBreached }],
    actorUser: liveAdmin
  });
  assert.equal(escResolvedRes.status, 'skipped');
  assert.match(escResolvedRes.skipped[0].reason, /incident_already_resolved/);

  // Direct service call on resolved incident also rejected (400)
  await assert.rejects(
    () =>
      require('../services/incidentService').incidentService.escalateIncident(
        String(resolvedBreached.id),
        { reason: 'Direct API attempt' },
        liveAdmin
      ),
    (err) => err.statusCode === 400
  );

  // Escalate active incident once at L1 via rule, then re-run at same level -> skipped without double-escalating
  const escActive1 = await ACTION_REGISTRY.escalate_incident.execute({
    actionConfig: { targetLevel: 1, maxEscalationLevel: 3, reason: 'SLA escalation test' },
    rule: { id: 'r-esc-dedupe', name: 'Dedupe Escalation' },
    targets: [{ targetType: 'incident', targetId: String(approachingCrit.id), record: approachingCrit }],
    actorUser: liveAdmin
  });
  assert.equal(escActive1.status, 'succeeded');
  assert.equal(escActive1.escalated[0].newLevel, 1);

  const escActiveRepeat = await ACTION_REGISTRY.escalate_incident.execute({
    actionConfig: { targetLevel: 1, maxEscalationLevel: 3, reason: 'SLA escalation test' },
    rule: { id: 'r-esc-dedupe', name: 'Dedupe Escalation' },
    targets: [{ targetType: 'incident', targetId: String(approachingCrit.id), record: approachingCrit }],
    actorUser: liveAdmin
  });
  assert.equal(escActiveRepeat.status, 'skipped');
  assert.equal(escActiveRepeat.skipped[0].reason, 'already_at_or_above_L1');
});

test('Approval governance: anti-self-approval, deactivated/downgraded approver, expiry/rejection/replay prevention', async () => {
  const nowMs = Date.now();

  // Create breached active incident for Engineering
  const breachedInc = await db.create('alerts', {
    type: 'INCIDENT_REPORT',
    severity: 'high',
    priority: 'high',
    category: 'infrastructure',
    operationalArea: 'Engineering',
    department: 'Engineering',
    title: 'Breached Queue Consumer Incident',
    message: 'Unresolved past SLA.',
    assignedTo: '3',
    userId: '3',
    responsibleManagerId: '2',
    status: 'active',
    lifecycleStatus: 'acknowledged',
    firstRespondedAt: new Date(nowMs - 14 * 3600000).toISOString(),
    responseDeadline: new Date(nowMs - 11 * 3600000).toISOString(),
    resolutionDeadline: new Date(nowMs - 3600000).toISOString(),
    createdAt: new Date(nowMs - 15 * 3600000).toISOString()
  });

  // Rule created by Engineering Manager (#2 Rohan), requiring approval
  const escRuleRes = await apiReq('POST', '/automations', {
    token: engManagerToken,
    body: {
      name: 'Breached SLA Escalation (Approval Required)',
      scope: 'department',
      department: 'Engineering',
      triggerType: 'threshold',
      triggerConfig: { metric: 'sla_breached' },
      conditions: { severity: ['high'] },
      actions: [{ type: 'escalate_incident', requiresApproval: true, config: { targetLevel: 1 } }],
      approvalLevel: 'manager_approval'
    }
  });
  assert.equal(escRuleRes.status, 201);
  const escRule = escRuleRes.json.data.rule;

  const awaitingRun = await automationEngine.executeRule(escRule, { nowMs });
  assert.equal(awaitingRun.status, 'awaiting_approval');
  assert.equal((await db.findById('alerts', breachedInc.id)).escalationLevel || 0, 0, 'Must NOT escalate before approval');

  // 1. Creator (#2 Rohan) CANNOT self-approve high-impact run
  const selfApprove = await apiReq('POST', `/automations/runs/${awaitingRun.id}/approve`, {
    token: engManagerToken,
    body: { notes: 'Self approval attempt' }
  });
  assert.equal(selfApprove.status, 403);

  // 2. Cross-department manager (HR) CANNOT approve Engineering rule run
  if (hrManagerToken) {
    const crossDeptApprove = await apiReq('POST', `/automations/runs/${awaitingRun.id}/approve`, {
      token: hrManagerToken
    });
    assert.equal(crossDeptApprove.status, 403);
  }

  // 3. Deactivated user CANNOT approve even with previously valid token
  const tempMgr = await db.create('users', {
    name: 'Temp Inactive Admin',
    email: 'temp.inactive@nexoratech.in',
    passwordHash: 'unused',
    role: 'admin',
    isActive: false
  });
  await assert.rejects(
    () => automationEngine.decideApproval(awaitingRun.id, 'approve', { id: tempMgr.id, role: 'admin', name: tempMgr.name }),
    (err) => err.statusCode === 403
  );

  // 4. User whose live DB role was downgraded to employee CANNOT approve even with stale admin reqUser claim
  const downgradedUser = await db.create('users', {
    name: 'Downgraded User',
    email: 'downgraded@nexoratech.in',
    passwordHash: 'unused',
    role: 'employee',
    isActive: true
  });
  await assert.rejects(
    () => automationEngine.decideApproval(awaitingRun.id, 'approve', { id: downgradedUser.id, role: 'admin', name: downgradedUser.name }),
    (err) => err.statusCode === 403
  );

  // 5. Authorized Admin (#1 Arjun) approves -> escalation executes once & audit recorded
  const adminApprove = await apiReq('POST', `/automations/runs/${awaitingRun.id}/approve`, {
    token: adminToken,
    body: { notes: 'Approved SLA escalation' }
  });
  assert.equal(adminApprove.status, 200);
  assert.equal(adminApprove.json.data.run.status, 'succeeded');
  assert.equal(adminApprove.json.data.run.approvalRequest.decidedBy, '1');
  assert.equal((await db.findById('alerts', breachedInc.id)).escalationLevel, 1);

  // 6. Replay approval attempt returns 409 & never executes again
  const replayApprove = await apiReq('POST', `/automations/runs/${awaitingRun.id}/approve`, {
    token: adminToken
  });
  assert.equal(replayApprove.status, 409);

  // 7. Expired approval request rejected (409) and transitioned cleanly
  const expRun = await apiReq('POST', `/automations/runs/${awaitingRun.id}/reject`, { token: adminToken });
  assert.equal(expRun.status, 409);
  await automationStore.updateRule(escRule.id, { nextRunAt: new Date(nowMs - 1000).toISOString() });
  const breach2 = await db.create('alerts', {
    type: 'INCIDENT_REPORT',
    severity: 'high',
    priority: 'high',
    department: 'Engineering',
    title: 'Second Breached Incident for Expiry Check',
    message: 'Unresolved',
    responsibleManagerId: '2',
    status: 'active',
    lifecycleStatus: 'open',
    resolutionDeadline: new Date(nowMs - 3600000).toISOString(),
    createdAt: new Date(nowMs - 15 * 3600000).toISOString()
  });
  const awaiting2 = await automationEngine.executeRule(escRule, { nowMs: nowMs + 10000000 });
  assert.equal(awaiting2.status, 'awaiting_approval');
  await assert.rejects(
    () =>
      automationEngine.decideApproval(
        awaiting2.id,
        'approve',
        { id: '1', role: 'admin', name: 'Arjun' },
        { nowMs: Date.parse(awaiting2.approvalRequest.expiresAt) + 60000 }
      ),
    (err) => err.statusCode === 409
  );
  // Resolve breach2 so later tests stay clean
  await db.update('alerts', breach2.id, { status: 'resolved', lifecycleStatus: 'resolved' });
});

test('Outbox crash recovery, duplicate events, stale lock recovery, exponential retry, timeout, atomic failure & kill switch', async () => {
  const nowMs = Date.now();

  // 1. Event-driven rule + Persistent Outbox crash recovery + duplicate event deduplication
  const evtRuleRes = await apiReq('POST', '/automations', {
    token: adminToken,
    body: {
      name: 'Outbox Critical Incident Event Notifier',
      triggerType: 'event',
      triggerConfig: { eventType: 'incident.created' },
      conditions: { severity: ['critical'] },
      actions: [{ type: 'notify_managers', config: { title: 'Immediate Critical Outbox Notice' } }]
    }
  });
  assert.equal(evtRuleRes.status, 201);
  const evtRule = evtRuleRes.json.data.rule;

  // Enqueue a simulated interrupted 'processing' outbox event with dead lockOwner
  const incEvtTarget = await db.create('alerts', {
    type: 'INCIDENT_REPORT',
    severity: 'critical',
    department: 'Engineering',
    title: 'Outbox Crash Recovery Critical Event',
    message: 'Pending crash recovery',
    responsibleManagerId: '2',
    status: 'active',
    lifecycleStatus: 'open'
  });

  const beforeNotifs = (await db.findAll('notifications')).length;
  const dupKey = `crash-recovery-evt-${incEvtTarget.id}`;
  // Write directly to persistent outbox store (simulating event persisted prior to crash)
  const crashedEvt = await automationStore.appendOutboxEvent({
    id: `evt-crash-${incEvtTarget.id}`,
    eventType: 'incident.created',
    eventKey: dupKey,
    payload: { incidentId: String(incEvtTarget.id), severity: 'critical' },
    status: 'processing',
    attempts: 1,
    lockOwner: 'dead-pid-99999',
    lockExpiresAt: new Date(nowMs - 60000).toISOString(),
    createdAt: new Date(nowMs - 90000).toISOString(),
    processedAt: null
  });
  // Duplicate enqueue with same eventKey is ignored idempotently
  const dupSaved = await automationOutbox.enqueueEvent(
    'incident.created',
    { incidentId: String(incEvtTarget.id), severity: 'critical' },
    { eventKey: dupKey, nowMs }
  );
  assert.equal(dupSaved.id, crashedEvt.id);

  // Also inject a stale 'running' run lock from previous crashed boot process
  await db.create(COLLECTIONS.RUNS, {
    ruleId: evtRule.id,
    ruleName: evtRule.name,
    triggerType: 'scheduled',
    idempotencyKey: `stale-crash-${nowMs}`,
    status: 'running',
    attemptCount: 1,
    maxAttempts: 2,
    lockOwner: 'dead-pid-88888',
    lockExpiresAt: new Date(nowMs - 5000).toISOString(),
    startedAt: new Date(nowMs - 10000).toISOString(),
    logs: []
  });

  const recSummary = await automationEngine.recoverOnStartup({ nowMs });
  assert.ok(recSummary.staleRunsRecovered >= 1, 'Recovered stale lock run');
  assert.ok(recSummary.outboxProcessed >= 1, 'Recovered and processed pending outbox event');
  assert.equal((await db.findAll('notifications')).length, beforeNotifs + 1, 'Outbox delivered notification once');

  // Re-running recoverOnStartup does NOT duplicate notification
  await automationEngine.recoverOnStartup({ nowMs });
  assert.equal((await db.findAll('notifications')).length, beforeNotifs + 1);

  // Also test real end-to-end incidentService.createIncident -> outbox -> processed notification
  const apiInc = await apiReq('POST', '/incidents', {
    token: engManagerToken,
    body: {
      title: 'Outbox Live Incident Event Triggered',
      message: 'Critical incident created via REST API triggers outbox.',
      severity: 'critical',
      department: 'Engineering'
    }
  });
  assert.equal(apiInc.status, 201);
  // Wait briefly for non-blocking outbox listener or flush cleanly
  await automationEngine.processOutbox({ nowMs: Date.now() });
  const outboxAll = await automationStore.listOutboxEvents();
  const createdEvt = outboxAll.find((e) => e.eventKey === `incident.created:${apiInc.json.data.incident.id}`);
  assert.ok(createdEvt);
  assert.equal(createdEvt.status, 'processed');

  // 2. Retry with exponential backoff & timeout exhaustion
  let callCount = 0;
  ACTION_REGISTRY.test_phase4_flaky = {
    type: 'test_phase4_flaky',
    label: 'Flaky Test Action',
    highImpact: false,
    allowedRoles: ['admin'],
    async execute({ actionConfig }) {
      callCount += 1;
      if (actionConfig.mode === 'timeout') {
        await new Promise((r) => setTimeout(r, 150));
        return { status: 'succeeded' };
      }
      if (callCount === 1) throw new Error('Transient downstream error');
      return { status: 'succeeded' };
    }
  };

  try {
    const flakyRule = (
      await apiReq('POST', '/automations', {
        token: adminToken,
        body: {
          name: 'Flaky Retry Rule',
          triggerType: 'scheduled',
          triggerConfig: { intervalMinutes: 5 },
          actions: [{ type: 'test_phase4_flaky', config: { mode: 'flaky' } }],
          retryPolicy: { maxAttempts: 2, baseDelayMs: 500, timeoutMs: 2000 }
        }
      })
    ).json.data.rule;

    const failAttempt1 = await automationEngine.executeRule(flakyRule, { nowMs });
    assert.equal(failAttempt1.status, 'failed');
    assert.ok(failAttempt1.nextRetryAt, 'Exponential backoff scheduled nextRetryAt');

    const retried = await automationEngine.processDueRetries({ nowMs: nowMs + 1000 });
    const flakyRetried = retried.find((r) => String(r.ruleId) === String(flakyRule.id));
    assert.ok(flakyRetried, 'Expected flakyRule retry execution');
    assert.equal(flakyRetried.status, 'succeeded');
    assert.equal(flakyRetried.attemptCount, 2);

    // Timeout exhaustion hits timed_out terminally with maxAttempts: 1
    const slowRule = (
      await apiReq('POST', '/automations', {
        token: adminToken,
        body: {
          name: 'Timeout Terminal Rule',
          triggerType: 'scheduled',
          triggerConfig: { intervalMinutes: 5 },
          actions: [{ type: 'test_phase4_flaky', config: { mode: 'timeout' } }],
          retryPolicy: { maxAttempts: 1, timeoutMs: 55 }
        }
      })
    ).json.data.rule;
    const timedOut = await automationEngine.executeRule(slowRule, { nowMs: nowMs + 5000 });
    assert.equal(timedOut.status, 'timed_out');
    assert.equal(timedOut.nextRetryAt, null);
  } finally {
    delete ACTION_REGISTRY.test_phase4_flaky;
  }

  // 3. Atomic persistence failure does NOT corrupt automationRules.json
  const rulesBeforeFail = await automationStore.listRules();
  automationStore._simulateWriteFailureOnce = COLLECTIONS.RULES;
  await assert.rejects(
    () =>
      automationStore.createRule({
        name: 'Failed Write Rule',
        triggerType: 'scheduled',
        triggerConfig: { intervalMinutes: 10 },
        actions: []
      }),
    (err) => err.code === 'SIMULATED_ATOMIC_WRITE_FAIL'
  );
  const rulesAfterFail = await automationStore.listRules();
  assert.equal(rulesAfterFail.length, rulesBeforeFail.length, 'Original JSON preserved cleanly on atomic write failure');

  // 4. Execution-time RBAC check denies deactivated creator
  const tempAdmin = await db.create('users', {
    name: 'Ex Admin',
    email: 'ex.admin@nexoratech.in',
    passwordHash: 'unused',
    role: 'admin',
    isActive: true
  });
  const orphanRule = await automationStore.createRule({
    name: 'Orphaned Creator Rule',
    enabled: true,
    scope: 'organization',
    triggerType: 'scheduled',
    triggerConfig: { intervalMinutes: 5 },
    actions: [{ type: 'generate_operational_summary', config: {} }],
    createdBy: String(tempAdmin.id),
    createdByName: tempAdmin.name,
    createdByRole: 'admin'
  });
  await db.update('users', tempAdmin.id, { isActive: false });
  const rbacBlocked = await automationEngine.executeRule(orphanRule, { nowMs: nowMs + 20000 });
  assert.equal(rbacBlocked.status, 'skipped');
  assert.equal(rbacBlocked.reason, 'rbac_denied');

  // 5. Global Automation Kill Switch (API + mid-execution shutdown)
  ACTION_REGISTRY.test_phase4_ks_mid = {
    type: 'test_phase4_ks_mid',
    label: 'Kill Switch Mid-Execution Probe',
    highImpact: false,
    allowedRoles: ['admin'],
    async execute() {
      await require('../services/systemConfigService').setKillSwitch(
        { automationEnabled: false, reason: 'Mid-execution emergency halt' },
        { id: '1', name: 'Arjun Rao', role: 'admin' }
      );
      return { status: 'succeeded' };
    }
  };
  try {
    const midKsRule = (
      await apiReq('POST', '/automations', {
        token: adminToken,
        body: {
          name: 'Mid-Cycle Kill Switch Rule',
          triggerType: 'scheduled',
          triggerConfig: { intervalMinutes: 5 },
          actions: [
            { type: 'test_phase4_ks_mid', config: {} },
            { type: 'generate_operational_summary', config: {} }
          ],
          retryPolicy: { maxAttempts: 1 }
        }
      })
    ).json.data.rule;
    const midRun = await automationEngine.executeRule(midKsRule, { nowMs: nowMs + 25000 });
    assert.equal(midRun.status, 'failed');
    assert.match(midRun.error, /kill switch/i);
  } finally {
    delete ACTION_REGISTRY.test_phase4_ks_mid;
  }

  const pausedCycle = await automationEngine.runScheduledAndThresholdCycle({ nowMs: nowMs + 30000 });
  assert.equal(pausedCycle.skipped, true);
  assert.equal(pausedCycle.reason, 'automation_kill_switch');

  // Restore automation kill switch
  await apiReq('PUT', '/automations/kill-switch', {
    token: adminToken,
    body: { automationEnabled: true, aiEnabled: true, reason: null }
  });

  // Verify audit trail captured rule creation, approvals, stale recovery & kill switch
  const auditLogs = await db.findAll('auditLogs');
  assert.ok(auditLogs.some((a) => a.action === 'AUTOMATION_RULE_CREATED'));
  assert.ok(auditLogs.some((a) => a.action === 'AUTOMATION_RUN_APPROVED'));
  assert.ok(auditLogs.some((a) => a.action === 'AUTOMATION_STALE_LOCK_RECOVERED'));
  assert.ok(auditLogs.some((a) => a.action === 'SYSTEM_KILL_SWITCH_UPDATED'));
});

test('AI Assistant proposes automation rule with confirmation card and persists only after confirm', async () => {
  const beforeRulesCount = (await automationStore.listRules()).length;
  const chatRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Notify managers whenever a critical incident is approaching its SLA' }
  });
  assert.equal(chatRes.status, 200);
  const pending = chatRes.json.data.message.pendingAction;
  assert.ok(pending, 'AI assistant presents confirmation card for automation rule');
  assert.equal(pending.toolName, 'create_automation_rule');
  assert.match(chatRes.json.data.message.content, /Trigger:/i);
  assert.match(chatRes.json.data.message.content, /Conditions:/i);
  assert.match(chatRes.json.data.message.content, /Recipients:/i);
  assert.equal((await automationStore.listRules()).length, beforeRulesCount, 'Rule NOT saved before confirmation');

  const confirmRes = await apiReq('POST', '/ai/actions/confirm', {
    token: adminToken,
    body: { conversationId: chatRes.json.data.conversation.id, confirmationId: pending.confirmationId }
  });
  assert.equal(confirmRes.status, 200);
  const savedRule = confirmRes.json.data.result.record;
  assert.equal((await automationStore.listRules()).length, beforeRulesCount + 1);
  assert.equal(savedRule.triggerType, 'threshold');
  assert.equal(savedRule.triggerConfig.metric, 'sla_approaching');
  assert.equal(savedRule.source, 'ai');

  // Verify remaining 5 acceptance NL queries against AI chat endpoint
  const listRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'List my automation rules.' }
  });
  assert.equal(listRes.status, 200);
  assert.match(listRes.json.data.message.content, /Configured Automation Rules/i);

  // Employee cannot list automation rules via AI chat
  const empListRes = await apiReq('POST', '/ai/chat', {
    token: engEmployeeToken,
    body: { message: 'List my automation rules.' }
  });
  assert.equal(empListRes.status, 200);
  assert.equal(empListRes.json.data.message.intent, 'rbac_boundary');

  // Disable via natural language ("Disable the critical incident automation.") in conversation context -> confirmation card -> disabled in DB
  const toggleChat = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: {
      conversationId: chatRes.json.data.conversation.id,
      message: 'Disable the critical incident automation.'
    }
  });
  assert.equal(toggleChat.status, 200);
  const togglePending = toggleChat.json.data.message.pendingAction;
  assert.ok(togglePending, 'Toggle requires confirmation');
  assert.equal(togglePending.toolName, 'toggle_automation_rule');
  const toggleConfirm = await apiReq('POST', '/ai/actions/confirm', {
    token: adminToken,
    body: { conversationId: toggleChat.json.data.conversation.id, confirmationId: togglePending.confirmationId }
  });
  assert.equal(toggleConfirm.status, 200);
  assert.equal(toggleConfirm.json.data.result.record.enabled, false);

  const runsFiveRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Show me the last five automation executions.' }
  });
  assert.equal(runsFiveRes.status, 200);
  assert.match(runsFiveRes.json.data.message.content, /Recent Automation Runs/i);

  const failDiagRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Why did the last automation fail?' }
  });
  assert.equal(failDiagRes.status, 200);
  assert.match(failDiagRes.json.data.message.content, /Latest Automation Failure Diagnosis|Failure Reason/i);
});
