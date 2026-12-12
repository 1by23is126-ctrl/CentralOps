const dbService = require('../../utils/dbService');
const auditService = require('../auditService');
const notificationService = require('../notificationService');
const systemConfigService = require('../systemConfigService');
const scopedContextService = require('../ai/scopedContextService');
const { automationStore } = require('./automationStore');
const automationOutbox = require('./automationOutbox');
const { automationService } = require('./automationService');
const {
  ACTION_REGISTRY,
  evaluateRuleMatches,
  computeNextRunAt,
  getScheduleWindowKey
} = require('./automationRegistry');

const DEFAULT_APPROVAL_TTL_MS = 24 * 3600 * 1000;

function withTimeout(promise, timeoutMs, label) {
  const ms = Math.max(50, Number(timeoutMs) || 10000);
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Automation action "${label}" timed out after ${ms}ms.`);
      err.statusCode = 504;
      err.code = 'EXECUTION_TIMEOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

class AutomationEngine {
  async _loadLiveAuthorizedActor(rule) {
    if (!rule?.createdBy) {
      return { authorized: false, reason: 'Rule has no owning creator.' };
    }
    const user = await dbService.findById('users', rule.createdBy);
    if (!user || !user.isActive) {
      return { authorized: false, reason: `Rule creator (${rule.createdBy}) is inactive or missing.` };
    }
    if (!['admin', 'manager'].includes(user.role)) {
      return { authorized: false, reason: `Rule creator role "${user.role}" cannot execute workspace automations.` };
    }
    if (user.role === 'manager') {
      if (rule.scope === 'organization') {
        return { authorized: false, reason: 'Manager cannot execute organization-scoped automation.' };
      }
      const { allowedDepts } = await automationService._getManagerScope(user);
      if (
        rule.department &&
        allowedDepts.size > 0 &&
        !allowedDepts.has(String(rule.department).trim().toLowerCase())
      ) {
        return { authorized: false, reason: `Creator no longer holds authority over department "${rule.department}".` };
      }
    }
    return {
      authorized: true,
      user: { id: String(user.id), email: user.email, role: user.role, name: user.name }
    };
  }

  async _checkKillSwitches(rule) {
    const cfg = await systemConfigService.getConfig();
    if (!cfg.automationEnabled) {
      return { blocked: true, reason: 'automation_kill_switch', message: 'Automation kill switch is active.' };
    }
    if (rule?.source === 'ai' && !cfg.aiEnabled) {
      return { blocked: true, reason: 'ai_kill_switch', message: 'Global AI kill switch paused AI-created automation.' };
    }
    return { blocked: false, cfg };
  }

  _buildIdempotencyKey(rule, { event = null, targets = [], nowMs = Date.now(), isManual = false, scheduleDueMs = null } = {}) {
    if (isManual) {
      return `manual:${rule.id}:${nowMs}:${Math.random().toString(36).slice(2, 8)}`;
    }
    if (event?.eventKey) {
      return `evt:${rule.id}:${event.eventKey}`;
    }
    if (rule.triggerType === 'scheduled') {
      const refMs = scheduleDueMs || (rule.nextRunAt ? new Date(rule.nextRunAt).getTime() : nowMs);
      return getScheduleWindowKey(rule, refMs);
    }
    const windowMs = Math.max(1, Number(rule.dedupeWindowMinutes || 60)) * 60000;
    const bucket = Math.floor(nowMs / windowMs);
    const targetKey = targets
      .map((t) => `${t.targetType}:${t.targetId}`)
      .sort()
      .join(',')
      .slice(0, 120);
    return `thr:${rule.id}:${bucket}:${targetKey || 'none'}`;
  }

  async _executeActionsForRun(runId, rule, actorUser, targets, scopedData, nowMs) {
    const logs = [];
    const actionResults = [];
    const timeoutMs = Number(rule.retryPolicy?.timeoutMs) || 10000;

    for (const action of rule.actions || []) {
      const ks = await this._checkKillSwitches(rule);
      if (ks.blocked) {
        logs.push(`[${new Date().toISOString()}] Aborted action "${action.type}": ${ks.message}`);
        const haltedErr = new Error(ks.message);
        haltedErr.code = ks.reason.toUpperCase();
        haltedErr.nonRetryable = true;
        throw haltedErr;
      }

      const handler = ACTION_REGISTRY[action.type];
      if (!handler) {
        const err = new Error(`Unregistered automation action "${action.type}".`);
        err.nonRetryable = true;
        throw err;
      }
      if (!handler.allowedRoles.includes(actorUser.role)) {
        const err = new Error(`Role "${actorUser.role}" cannot execute action "${action.type}".`);
        err.statusCode = 403;
        err.nonRetryable = true;
        throw err;
      }

      const res = await withTimeout(
        handler.execute({
          actionConfig: action.config || {},
          rule,
          targets,
          scopedData,
          actorUser,
          nowMs
        }),
        timeoutMs,
        action.type
      );
      actionResults.push(res);
      logs.push(`[${new Date().toISOString()}] Executed ${action.type}: status=${res.status}.`);
    }

    return { actionResults, logs };
  }

  /**
   * Executes a single rule end-to-end with kill-switch checks, execution-time RBAC revalidation,
   * atomic claim/idempotency locking, approval gating, timeout handling, and backoff retry scheduling.
   */
  async executeRule(rule, { event = null, nowMs = Date.now(), isManual = false, triggeredByUser = null, scheduleDueMs = null } = {}) {
    if (!rule) return { status: 'skipped', reason: 'missing_rule' };
    if (!rule.enabled && !isManual) {
      return { status: 'skipped', reason: 'rule_disabled', ruleId: rule.id };
    }

    const ks = await this._checkKillSwitches(rule);
    if (ks.blocked) {
      return { status: 'skipped', reason: ks.reason, message: ks.message, ruleId: rule.id };
    }

    // Revalidate creator's LIVE RBAC and department scope at execution time
    const liveAuth = await this._loadLiveAuthorizedActor(rule);
    if (!liveAuth.authorized) {
      await auditService.log({
        action: 'AUTOMATION_RBAC_DENIED',
        performedBy: triggeredByUser?.id || rule.createdBy || null,
        performedByName: triggeredByUser?.name || rule.createdByName || 'System',
        targetResource: 'automation_rules',
        targetId: rule.id,
        details: { reason: liveAuth.reason, ruleName: rule.name }
      });
      return { status: 'skipped', reason: 'rbac_denied', message: liveAuth.reason, ruleId: rule.id };
    }
    const actorUser = liveAuth.user;

    // Evaluate trigger + conditions first so threshold scans with 0 matches don't pollute run locks/approvals
    const evaluation = await evaluateRuleMatches(rule, actorUser, { event, nowMs });
    if (!evaluation.matched || evaluation.targets.length === 0) {
      if (rule.triggerType === 'scheduled') {
        await automationStore.updateRule(rule.id, {
          lastRunAt: new Date(nowMs).toISOString(),
          lastStatus: 'skipped',
          nextRunAt: computeNextRunAt(rule.triggerConfig, rule.timezone, nowMs)
        });
      }
      return { status: 'skipped', reason: 'no_matching_targets', ruleId: rule.id };
    }

    const idempotencyKey = this._buildIdempotencyKey(rule, {
      event,
      targets: evaluation.targets,
      nowMs,
      isManual,
      scheduleDueMs
    });

    const maxAttempts = Number(rule.retryPolicy?.maxAttempts) || 3;
    const timeoutMs = Number(rule.retryPolicy?.timeoutMs) || 10000;
    const claim = await automationStore.tryClaimRun({
      ruleId: rule.id,
      ruleName: rule.name,
      triggerType: rule.triggerType,
      idempotencyKey,
      eventId: event?.id || null,
      lockTtlMs: Math.max(timeoutMs * 2, 30000),
      nowMs,
      maxAttempts,
      meta: {
        isManual,
        triggeredBy: triggeredByUser?.id ? String(triggeredByUser.id) : 'system',
        summary: evaluation.summary
      }
    });

    if (!claim.claimed) {
      return {
        status: 'skipped',
        reason: claim.reason,
        ruleId: rule.id,
        existingRunId: claim.existingRun?.id || null
      };
    }

    const run = claim.run;
    const matchedTargets = evaluation.targets.map((t) => ({
      targetType: t.targetType,
      targetId: t.targetId,
      title: t.record?.title || t.record?.area || t.targetId
    }));

    // Check if rule or any action requires explicit human approval before executing mutations
    const requiresApproval =
      rule.approvalLevel !== 'auto' || (rule.actions || []).some((a) => a.requiresApproval === true);

    if (requiresApproval) {
      const expiresAt = new Date(nowMs + DEFAULT_APPROVAL_TTL_MS).toISOString();
      const approvalRequest = {
        requiredLevel: rule.approvalLevel === 'auto' ? 'manager_approval' : rule.approvalLevel,
        requiredRoles: rule.approvalLevel === 'admin_approval' ? ['admin'] : ['admin', 'manager'],
        requestedBy: String(rule.createdBy),
        requestedAt: new Date(nowMs).toISOString(),
        expiresAt,
        decision: null,
        targetSummary: matchedTargets.map((t) => `#${t.targetId} ${t.title}`).join('; ')
      };

      const awaitingRun = await automationStore.updateRun(run.id, (curr) => ({
        status: 'awaiting_approval',
        matchedTargets,
        approvalRequest,
        lockOwner: null,
        lockToken: null,
        lockExpiresAt: null,
        logs: [
          ...(curr.logs || []),
          `[${new Date(nowMs).toISOString()}] Matched ${matchedTargets.length} target(s); paused awaiting ${approvalRequest.requiredLevel}.`
        ]
      }));

      await automationStore.updateRule(rule.id, {
        lastRunAt: new Date(nowMs).toISOString(),
        lastStatus: 'awaiting_approval',
        ...(rule.triggerType !== 'event'
          ? { nextRunAt: computeNextRunAt(rule.triggerConfig, rule.timezone, nowMs) }
          : {})
      });

      await auditService.log({
        action: 'AUTOMATION_APPROVAL_REQUESTED',
        performedBy: actorUser.id,
        performedByName: actorUser.name,
        targetResource: 'automation_runs',
        targetId: run.id,
        details: { ruleId: rule.id, ruleName: rule.name, matchedTargets }
      });

      // Notify eligible approvers (excluding creator when self-approval is disallowed)
      const users = await dbService.findAll('users');
      const approverIds = users
        .filter((u) => {
          if (!u.isActive) return false;
          if (!approvalRequest.requiredRoles.includes(u.role)) return false;
          if (!rule.allowSelfApproval && String(u.id) === String(rule.createdBy)) return false;
          return true;
        })
        .map((u) => String(u.id));

      if (approverIds.length > 0) {
        await notificationService.createNotificationsForUsers(approverIds, {
          type: 'warning',
          category: 'automation',
          priority: 'high',
          title: `Automation Approval Needed: ${rule.name}`,
          message: `${matchedTargets.length} target(s) matched (${approvalRequest.targetSummary}). Approve or reject run #${run.id.slice(0, 8)}.`
        });
      }

      return awaitingRun;
    }

    return this._executeClaimedRun(run, rule, actorUser, evaluation.targets, matchedTargets, evaluation.scopedData, nowMs);
  }

  async _executeClaimedRun(run, rule, actorUser, targets, matchedTargets, scopedData, nowMs = Date.now()) {
    try {
      const { actionResults, logs } = await this._executeActionsForRun(
        run.id,
        rule,
        actorUser,
        targets,
        scopedData,
        nowMs
      );
      const endMs = Date.now();
      const finishedAt = new Date(endMs).toISOString();
      const allSkipped = actionResults.length > 0 && actionResults.every((r) => r.status === 'skipped');
      const finalStatus = allSkipped ? 'skipped' : 'succeeded';

      const finalized = await automationStore.updateRun(run.id, (curr) => ({
        status: finalStatus,
        matchedTargets,
        actionResults,
        lockOwner: null,
        lockToken: null,
        lockExpiresAt: null,
        finishedAt,
        durationMs: Math.max(0, endMs - new Date(curr.startedAt || nowMs).getTime()),
        logs: [...(curr.logs || []), ...logs, `[${finishedAt}] Run completed with status=${finalStatus}.`]
      }));

      await automationStore.updateRule(rule.id, {
        lastRunAt: finishedAt,
        lastStatus: finalStatus,
        ...(rule.triggerType !== 'event'
          ? { nextRunAt: computeNextRunAt(rule.triggerConfig, rule.timezone, nowMs) }
          : {})
      });

      await auditService.log({
        action: 'AUTOMATION_RUN_COMPLETED',
        performedBy: actorUser.id,
        performedByName: actorUser.name,
        targetResource: 'automation_runs',
        targetId: run.id,
        details: { ruleId: rule.id, ruleName: rule.name, status: finalStatus, matchedCount: matchedTargets.length }
      });

      return finalized;
    } catch (err) {
      const endMs = Date.now();
      const endIso = new Date(endMs).toISOString();
      const isTimeout = err.code === 'EXECUTION_TIMEOUT' || err.statusCode === 504;
      const attempt = Number(run.attemptCount) || 1;
      const maxAttempts = Number(rule.retryPolicy?.maxAttempts) || Number(run.maxAttempts) || 3;
      const canRetry = !err.nonRetryable && attempt < maxAttempts;

      const baseDelay = Number(rule.retryPolicy?.baseDelayMs) || 1000;
      const maxDelay = Number(rule.retryPolicy?.maxDelayMs) || 30000;
      const backoffMs = Math.min(maxDelay, baseDelay * Math.pow(2, attempt - 1));
      const nextRetryAt = canRetry ? new Date(nowMs + backoffMs).toISOString() : null;
      const nextStatus = isTimeout && !canRetry ? 'timed_out' : 'failed';

      const failedRun = await automationStore.updateRun(run.id, (curr) => ({
        status: nextStatus,
        matchedTargets,
        error: err.message,
        nextRetryAt,
        lockOwner: null,
        lockToken: null,
        lockExpiresAt: null,
        finishedAt: canRetry ? null : endIso,
        durationMs: Math.max(0, endMs - new Date(curr.startedAt || nowMs).getTime()),
        logs: [
          ...(curr.logs || []),
          `[${endIso}] Attempt ${attempt}/${maxAttempts} failed (${err.code || 'ERROR'}): ${err.message}` +
            (canRetry ? ` — Retry scheduled at ${nextRetryAt}.` : ' — No retries remaining.')
        ]
      }));

      await automationStore.updateRule(rule.id, {
        lastRunAt: endIso,
        lastStatus: nextStatus,
        ...(rule.triggerType !== 'event'
          ? { nextRunAt: computeNextRunAt(rule.triggerConfig, rule.timezone, nowMs) }
          : {})
      });

      await auditService.log({
        action: 'AUTOMATION_RUN_FAILED',
        performedBy: actorUser.id,
        performedByName: actorUser.name,
        targetResource: 'automation_runs',
        targetId: run.id,
        details: { ruleId: rule.id, status: nextStatus, error: err.message, attempt, nextRetryAt }
      });

      return failedRun;
    }
  }

  /**
   * Re-checks live approver status/role/department, prevents unauthorized self-approval,
   * verifies approval isn't expired or already decided, and executes approved actions once.
   */
  async decideApproval(runId, decision, reqUser, { notes = '', nowMs = Date.now() } = {}) {
    if (!['approve', 'reject'].includes(decision)) {
      const err = new Error('Decision must be approve or reject.');
      err.statusCode = 400;
      throw err;
    }

    const ks = await systemConfigService.getConfig();
    if (decision === 'approve' && !ks.automationEnabled) {
      const err = new Error('Automation kill switch is active; cannot approve and execute run.');
      err.statusCode = 503;
      err.code = 'AUTOMATION_DISABLED_BY_ADMIN';
      throw err;
    }

    // 1. Reload LIVE approver account from users collection
    const liveApprover = reqUser?.id ? await dbService.findById('users', reqUser.id) : null;
    if (!liveApprover || !liveApprover.isActive) {
      const err = new Error('Approver account is inactive or no longer exists.');
      err.statusCode = 403;
      throw err;
    }
    if (!['admin', 'manager'].includes(liveApprover.role)) {
      const err = new Error('Employees are not authorized to approve or reject automation executions.');
      err.statusCode = 403;
      throw err;
    }

    const run = await automationStore.getRunById(runId);
    if (!run) {
      const err = new Error(`Automation run "${runId}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    const rule = await automationStore.getRuleById(run.ruleId);
    if (!rule) {
      const err = new Error(`Associated automation rule "${run.ruleId}" no longer exists.`);
      err.statusCode = 404;
      throw err;
    }

    const requiredLevel = run.approvalRequest?.requiredLevel || rule.approvalLevel;
    if (requiredLevel === 'admin_approval' && liveApprover.role !== 'admin') {
      const err = new Error('Administrator approval is required for this automation run.');
      err.statusCode = 403;
      throw err;
    }

    // Check manager's current department/scope at approval time
    if (liveApprover.role === 'manager') {
      await automationService.assertCanAccessRule(rule, {
        id: liveApprover.id,
        role: liveApprover.role,
        name: liveApprover.name
      });
    }

    // Prevent unauthorized self-approval on high-impact runs unless explicit policy allows admin self-approval
    if (
      decision === 'approve' &&
      (String(liveApprover.id) === String(rule.createdBy) ||
        String(liveApprover.id) === String(run.approvalRequest?.requestedBy))
    ) {
      const policyPermits = rule.allowSelfApproval === true && liveApprover.role === 'admin';
      if (!policyPermits) {
        const err = new Error(
          'Unauthorized self-approval: creator cannot approve their own high-impact automation run without explicit policy.'
        );
        err.statusCode = 403;
        throw err;
      }
    }

    // 2. Atomically claim approval transition under lock
    const claim = await automationStore.claimApprovalDecision(
      runId,
      decision,
      {
        id: String(liveApprover.id),
        name: liveApprover.name,
        role: liveApprover.role,
        notes
      },
      nowMs
    );
    if (!claim.ok) {
      const err = new Error(claim.message);
      err.statusCode = claim.statusCode || 409;
      throw err;
    }

    await auditService.log({
      action: decision === 'approve' ? 'AUTOMATION_RUN_APPROVED' : 'AUTOMATION_RUN_REJECTED',
      performedBy: liveApprover.id,
      performedByName: liveApprover.name,
      targetResource: 'automation_runs',
      targetId: runId,
      details: { ruleId: rule.id, ruleName: rule.name, decision, notes: notes || null }
    });

    if (decision === 'reject') {
      await automationStore.updateRule(rule.id, { lastStatus: 'rejected' });
      return claim.run;
    }

    // 3. Execute approved actions immediately under approver/live owner scope
    const liveOwner = await this._loadLiveAuthorizedActor(rule);
    if (!liveOwner.authorized) {
      const aborted = await automationStore.updateRun(runId, {
        status: 'failed',
        finishedAt: new Date(nowMs).toISOString(),
        error: liveOwner.reason
      });
      return aborted;
    }

    const evaluation = await evaluateRuleMatches(rule, liveOwner.user, { nowMs });
    const scopedTargets =
      evaluation.targets.length > 0
        ? evaluation.targets
        : (run.matchedTargets || []).map((mt) => ({ targetType: mt.targetType, targetId: mt.targetId, record: {} }));

    return this._executeClaimedRun(
      claim.run,
      rule,
      liveOwner.user,
      scopedTargets,
      run.matchedTargets || [],
      evaluation.scopedData,
      nowMs
    );
  }

  /**
   * Processes due failed runs with exponential backoff retry timestamps.
   */
  async processDueRetries({ nowMs = Date.now() } = {}) {
    const ks = await systemConfigService.getConfig();
    if (!ks.automationEnabled) return [];

    const allRuns = await automationStore.listRuns({ status: 'failed' });
    const dueRetries = allRuns.filter(
      (r) =>
        r.nextRetryAt &&
        new Date(r.nextRetryAt).getTime() <= nowMs &&
        (Number(r.attemptCount) || 1) < (Number(r.maxAttempts) || 3)
    );

    const results = [];
    for (const run of dueRetries) {
      const ksCheck = await systemConfigService.getConfig();
      if (!ksCheck.automationEnabled) break;

      const rule = await automationStore.getRuleById(run.ruleId);
      if (!rule || !rule.enabled) {
        await automationStore.updateRun(run.id, {
          status: 'skipped',
          nextRetryAt: null,
          finishedAt: new Date(nowMs).toISOString(),
          logs: [...(run.logs || []), `[${new Date(nowMs).toISOString()}] Retry cancelled: rule missing or disabled.`]
        });
        continue;
      }

      const liveAuth = await this._loadLiveAuthorizedActor(rule);
      if (!liveAuth.authorized) {
        await automationStore.updateRun(run.id, {
          nextRetryAt: null,
          finishedAt: new Date(nowMs).toISOString(),
          error: liveAuth.reason
        });
        continue;
      }

      // Atomically advance attemptCount and acquire run lock
      const reclaimed = await automationStore.updateRun(run.id, (curr) => {
        if (curr.status !== 'failed' || !curr.nextRetryAt) return curr;
        return {
          status: 'running',
          attemptCount: (Number(curr.attemptCount) || 1) + 1,
          nextRetryAt: null,
          lockOwner: automationStore.getProcessBootId(),
          lockExpiresAt: new Date(nowMs + 30000).toISOString(),
          logs: [...(curr.logs || []), `[${new Date(nowMs).toISOString()}] Retrying attempt ${(Number(curr.attemptCount) || 1) + 1}.`]
        };
      });
      if (!reclaimed || reclaimed.status !== 'running') continue;

      const evaluation = await evaluateRuleMatches(rule, liveAuth.user, { nowMs });
      const targets =
        evaluation.targets.length > 0
          ? evaluation.targets
          : (reclaimed.matchedTargets || []).map((t) => ({ targetType: t.targetType, targetId: t.targetId, record: {} }));

      const out = await this._executeClaimedRun(
        reclaimed,
        rule,
        liveAuth.user,
        targets,
        reclaimed.matchedTargets || [],
        evaluation.scopedData,
        nowMs
      );
      results.push(out);
    }

    return results;
  }

  /**
   * Durably processes pending persistent outbox events before marking them processed.
   * Serialized in-process so explicit calls wait for any active background outbox drain cleanly.
   */
  async processOutbox({ nowMs = Date.now() } = {}) {
    const run = async () => this._drainOutboxOnce({ nowMs });
    this._outboxChain = (this._outboxChain || Promise.resolve()).catch(() => {}).then(run);
    return this._outboxChain;
  }

  async _drainOutboxOnce({ nowMs = Date.now() } = {}) {
    const ks = await systemConfigService.getConfig();
    if (!ks.automationEnabled) return [];

    const pending = await automationStore.listOutboxEvents('pending');
    if (pending.length === 0) return [];

    const rules = (await automationStore.listRules()).filter((r) => r.enabled && r.triggerType === 'event');
    const processedResults = [];

    for (const evt of pending) {
      const ksInner = await systemConfigService.getConfig();
      if (!ksInner.automationEnabled) break;

      const claimed = await automationStore.claimOutboxEvent(evt.id, nowMs);
      if (!claimed) continue;

      const runOutcomes = [];
      let processingError = null;
      try {
        for (const rule of rules) {
          if (rule.triggerConfig?.eventType && rule.triggerConfig.eventType !== claimed.eventType) continue;
          const runOut = await this.executeRule(rule, { event: claimed, nowMs });
          runOutcomes.push({ ruleId: rule.id, status: runOut.status, runId: runOut.id || null });
        }
      } catch (err) {
        processingError = err;
      }

      if (processingError) {
        // Leave pending so server restart / next tick safely replays idempotently
        await automationStore.updateOutboxEvent(claimed.id, {
          status: 'pending',
          lockOwner: null,
          lockExpiresAt: null,
          lastError: processingError.message
        });
      } else {
        // Only mark processed AFTER all matched automation runs/claims were durably persisted
        await automationStore.updateOutboxEvent(claimed.id, {
          status: 'processed',
          lockOwner: null,
          lockExpiresAt: null,
          processedAt: new Date(nowMs).toISOString(),
          runOutcomes
        });
      }
      processedResults.push({ eventId: claimed.id, eventType: claimed.eventType, runOutcomes, error: processingError?.message || null });
    }

    return processedResults;
  }

  /**
   * Crash & server restart recovery: recovers stale run locks, interrupted outbox events,
   * replays due outbox events/retries, and audits recovery cleanly.
   */
  async recoverOnStartup({ nowMs = Date.now(), forceBootMismatch = true } = {}) {
    const staleRuns = await automationStore.recoverStaleRunLocks({ nowMs, forceBootMismatch });
    const expiredApprovals = await automationStore.expireOverdueApprovals({ nowMs });
    if (staleRuns.length > 0) {
      await auditService.log({
        action: 'AUTOMATION_STALE_LOCK_RECOVERED',
        performedBy: null,
        performedByName: 'SystemRecovery',
        targetResource: 'automation_runs',
        targetId: staleRuns.map((r) => r.id).join(','),
        details: { recoveredCount: staleRuns.length, runIds: staleRuns.map((r) => r.id) }
      });
    }

    const recoveredOutbox = await automationStore.recoverPendingOutboxEvents({ nowMs });
    const outboxResults = await this.processOutbox({ nowMs });
    const retryResults = await this.processDueRetries({ nowMs });

    return {
      staleRunsRecovered: staleRuns.length,
      expiredApprovalsCleaned: expiredApprovals.length,
      outboxPendingRecovered: recoveredOutbox.length,
      outboxProcessed: outboxResults.length,
      retriesExecuted: retryResults.length
    };
  }

  /**
   * Evaluates all enabled scheduled and threshold rules due at `nowMs`.
   */
  async runScheduledAndThresholdCycle({ nowMs = Date.now() } = {}) {
    const ks = await systemConfigService.getConfig();
    if (!ks.automationEnabled) {
      return { executed: [], skipped: true, reason: 'automation_kill_switch' };
    }

    const outboxResults = await this.processOutbox({ nowMs });
    const retryResults = await this.processDueRetries({ nowMs });

    const rules = await automationStore.listRules();
    const dueRules = rules.filter((r) => {
      if (!r.enabled) return false;
      if (r.triggerType !== 'scheduled' && r.triggerType !== 'threshold') return false;
      if (!r.nextRunAt) return true;
      return new Date(r.nextRunAt).getTime() <= nowMs;
    });

    const executed = [];
    for (const rule of dueRules) {
      // Mid-cycle kill-switch check so toggling off stops remaining rules in the same cycle
      const midKs = await systemConfigService.getConfig();
      if (!midKs.automationEnabled) {
        executed.push({ ruleId: rule.id, status: 'skipped', reason: 'automation_kill_switch' });
        break;
      }

      const dueMs = rule.nextRunAt ? new Date(rule.nextRunAt).getTime() : nowMs;
      const out = await this.executeRule(rule, { nowMs, scheduleDueMs: dueMs });
      executed.push(out);
    }

    return {
      executed,
      outboxProcessed: outboxResults.length,
      retriesExecuted: retryResults.length,
      skipped: false
    };
  }

  async runRuleManually(ruleId, reqUser, { nowMs = Date.now() } = {}) {
    const rule = await automationService.getRuleByIdForUser(ruleId, reqUser);
    return this.executeRule(rule, { nowMs, isManual: true, triggeredByUser: reqUser });
  }
}

const automationEngine = new AutomationEngine();

// Hook non-blocking outbox listener so live server processes react promptly while staying durable via outbox
automationOutbox.setOnEnqueuedListener(async () => {
  await automationEngine.processOutbox({ nowMs: Date.now() });
});

module.exports = {
  automationEngine,
  AutomationEngine
};
