const fs = require('fs').promises;
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const dbService = require('../../utils/dbService');

const COLLECTIONS = {
  RULES: 'automationRules',
  RUNS: 'automationRuns',
  OUTBOX: 'automationOutbox'
};

/**
 * Storage adapter for the CentralOps Automation Engine.
 *
 * Persistence & Locking Guarantees / Limitations:
 * - JSON collection locks (`dbService.withCollectionLock`) serialize read-modify-write cycles
 *   within a SINGLE Node.js process only. They do NOT provide distributed locking across
 *   multiple application instances or worker containers.
 * - Writes use atomic temp-file creation followed by rename (`_atomicWriteCollection`) so a
 *   process crash mid-write does not leave a truncated JSON file.
 * - Migration path to PostgreSQL: replace the methods of this class with SQL queries backed by
 *   `automation_rules`, `automation_runs` (with `UNIQUE (idempotency_key)` + `INSERT ... ON CONFLICT DO NOTHING`),
 *   and `automation_outbox` (`SELECT ... FOR UPDATE SKIP LOCKED`) while keeping all engine and
 *   service logic unchanged.
 */
class AutomationStore {
  constructor() {
    this.processBootId = `${process.pid}-${uuidv4()}`;
    this._simulateWriteFailureOnce = null;
  }

  getProcessBootId() {
    return this.processBootId;
  }

  getFilePath(collection) {
    return dbService.getFilePath(collection);
  }

  async _readCollectionRaw(collection) {
    return dbService._readFileRaw(collection);
  }

  async _atomicWriteCollection(collection, records) {
    await dbService.initializeDataDirectory();
    const targetPath = this.getFilePath(collection);
    const tempPath = `${targetPath}.${process.pid}.${uuidv4()}.tmp`;
    const serialized = JSON.stringify(records, null, 2);

    try {
      await fs.writeFile(tempPath, serialized, 'utf8');
      if (this._simulateWriteFailureOnce && this._simulateWriteFailureOnce === collection) {
        this._simulateWriteFailureOnce = null;
        const simErr = new Error(`Simulated atomic persistence failure for ${collection}`);
        simErr.code = 'SIMULATED_ATOMIC_WRITE_FAIL';
        throw simErr;
      }
      await fs.rename(tempPath, targetPath);
      return true;
    } catch (err) {
      await fs.unlink(tempPath).catch(() => {});
      throw err;
    }
  }

  async readCollection(collection) {
    return dbService.withCollectionLock(collection, () => this._readCollectionRaw(collection));
  }

  async mutateCollection(collection, mutator) {
    return dbService.withCollectionLock(collection, async () => {
      const current = await this._readCollectionRaw(collection);
      const list = Array.isArray(current) ? [...current] : [];
      const { nextRecords, result } = await mutator(list);
      if (nextRecords !== undefined) {
        await this._atomicWriteCollection(collection, nextRecords);
      }
      return result;
    });
  }

  // ==================== RULES ====================
  async listRules() {
    const rules = await this.readCollection(COLLECTIONS.RULES);
    return Array.isArray(rules) ? rules : [];
  }

  async getRuleById(ruleId) {
    const rules = await this.listRules();
    return rules.find((r) => String(r.id) === String(ruleId)) || null;
  }

  async createRule(ruleRecord) {
    return this.mutateCollection(COLLECTIONS.RULES, (list) => {
      const nowIso = new Date().toISOString();
      const created = {
        ...ruleRecord,
        id: ruleRecord.id || uuidv4(),
        createdAt: ruleRecord.createdAt || nowIso,
        updatedAt: nowIso
      };
      list.push(created);
      return { nextRecords: list, result: created };
    });
  }

  async updateRule(ruleId, updater) {
    return this.mutateCollection(COLLECTIONS.RULES, (list) => {
      const idx = list.findIndex((r) => String(r.id) === String(ruleId));
      if (idx === -1) return { nextRecords: undefined, result: null };
      const existing = list[idx];
      const patch = typeof updater === 'function' ? updater(existing) : updater;
      const updated = {
        ...existing,
        ...patch,
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: new Date().toISOString()
      };
      list[idx] = updated;
      return { nextRecords: list, result: updated };
    });
  }

  async deleteRule(ruleId) {
    return this.mutateCollection(COLLECTIONS.RULES, (list) => {
      const idx = list.findIndex((r) => String(r.id) === String(ruleId));
      if (idx === -1) return { nextRecords: undefined, result: false };
      list.splice(idx, 1);
      return { nextRecords: list, result: true };
    });
  }

  // ==================== RUNS & ATOMIC LOCK/IDEMPOTENCY CLAIM ====================
  async listRuns(filters = {}) {
    let runs = await this.readCollection(COLLECTIONS.RUNS);
    runs = Array.isArray(runs) ? runs : [];
    if (filters.ruleId) {
      runs = runs.filter((r) => String(r.ruleId) === String(filters.ruleId));
    }
    if (filters.status) {
      runs = runs.filter((r) => String(r.status) === String(filters.status));
    }
    runs.sort((a, b) => new Date(b.createdAt || b.startedAt || 0) - new Date(a.createdAt || a.startedAt || 0));
    return runs;
  }

  async getRunById(runId) {
    const runs = await this.readCollection(COLLECTIONS.RUNS);
    return (Array.isArray(runs) ? runs : []).find((r) => String(r.id) === String(runId)) || null;
  }

  /**
   * Atomically claims an execution slot for `(ruleId, idempotencyKey)` within the single-process
   * `automationRuns` lock. Rejects duplicates, active locks, and concurrent claims cleanly.
   */
  async tryClaimRun({
    ruleId,
    ruleName,
    triggerType,
    idempotencyKey,
    eventId = null,
    lockTtlMs = 60000,
    nowMs = Date.now(),
    maxAttempts = 3,
    meta = {}
  }) {
    return this.mutateCollection(COLLECTIONS.RUNS, (runs) => {
      const activeOrCompletedDup = runs.find(
        (r) =>
          r.idempotencyKey === idempotencyKey &&
          ['queued', 'running', 'succeeded', 'awaiting_approval', 'approved'].includes(r.status)
      );
      if (activeOrCompletedDup) {
        return {
          nextRecords: undefined,
          result: { claimed: false, reason: 'duplicate_idempotency_key', existingRun: activeOrCompletedDup }
        };
      }

      const activeRuleLock = runs.find(
        (r) =>
          String(r.ruleId) === String(ruleId) &&
          r.status === 'running' &&
          r.lockExpiresAt &&
          new Date(r.lockExpiresAt).getTime() > nowMs
      );
      if (activeRuleLock) {
        return {
          nextRecords: undefined,
          result: { claimed: false, reason: 'concurrent_rule_lock', existingRun: activeRuleLock }
        };
      }

      const nowIso = new Date(nowMs).toISOString();
      const lockExpiresAt = new Date(nowMs + Math.max(5000, lockTtlMs)).toISOString();
      const runRecord = {
        id: uuidv4(),
        ruleId: String(ruleId),
        ruleName: ruleName || null,
        triggerType,
        idempotencyKey,
        eventId,
        status: 'running',
        attemptCount: 1,
        maxAttempts,
        nextRetryAt: null,
        lockOwner: this.processBootId,
        lockToken: uuidv4(),
        lockExpiresAt,
        recoveredAfterRestart: false,
        startedAt: nowIso,
        finishedAt: null,
        durationMs: null,
        matchedTargets: [],
        actionResults: [],
        approvalRequest: null,
        error: null,
        logs: [`[${nowIso}] Claimed execution lock (owner=${this.processBootId}, key=${idempotencyKey}).`],
        meta,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      runs.push(runRecord);
      return { nextRecords: runs, result: { claimed: true, run: runRecord } };
    });
  }

  async updateRun(runId, updater) {
    return this.mutateCollection(COLLECTIONS.RUNS, (runs) => {
      const idx = runs.findIndex((r) => String(r.id) === String(runId));
      if (idx === -1) return { nextRecords: undefined, result: null };
      const existing = runs[idx];
      const patch = typeof updater === 'function' ? updater(existing) : updater;
      const updated = {
        ...existing,
        ...patch,
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: new Date().toISOString()
      };
      runs[idx] = updated;
      return { nextRecords: runs, result: updated };
    });
  }

  /**
   * Atomically transitions an `awaiting_approval` run to `approved` or `rejected` only if still
   * valid and unexpired, preventing double approval or post-expiry execution.
   */
  async claimApprovalDecision(runId, decision, approverInfo, nowMs = Date.now()) {
    return this.mutateCollection(COLLECTIONS.RUNS, (runs) => {
      const idx = runs.findIndex((r) => String(r.id) === String(runId));
      if (idx === -1) {
        return { nextRecords: undefined, result: { ok: false, statusCode: 404, message: 'Automation run not found.' } };
      }
      const existing = runs[idx];
      if (existing.status !== 'awaiting_approval') {
        return {
          nextRecords: undefined,
          result: {
            ok: false,
            statusCode: 409,
            message: `Automation run is already in "${existing.status}" state and cannot be re-decided.`
          }
        };
      }

      const expMs = existing.approvalRequest?.expiresAt
        ? new Date(existing.approvalRequest.expiresAt).getTime()
        : null;
      if (expMs !== null && !Number.isNaN(expMs) && nowMs > expMs) {
        const nowIso = new Date(nowMs).toISOString();
        const expiredRun = {
          ...existing,
          status: 'skipped',
          finishedAt: nowIso,
          approvalRequest: {
            ...(existing.approvalRequest || {}),
            decision: 'expired',
            decidedAt: nowIso
          },
          logs: [...(existing.logs || []), `[${nowIso}] Approval request expired prior to decision.`],
          updatedAt: nowIso
        };
        runs[idx] = expiredRun;
        return {
          nextRecords: runs,
          result: { ok: false, statusCode: 409, message: 'Approval request has expired.', run: expiredRun }
        };
      }

      const nowIso = new Date(nowMs).toISOString();
      const nextStatus = decision === 'approve' ? 'approved' : 'rejected';
      const updatedRun = {
        ...existing,
        status: nextStatus,
        ...(decision === 'reject' ? { finishedAt: nowIso } : {}),
        approvalRequest: {
          ...(existing.approvalRequest || {}),
          decision: decision === 'approve' ? 'approved' : 'rejected',
          decidedBy: String(approverInfo.id),
          decidedByName: approverInfo.name,
          decidedByRole: approverInfo.role,
          decidedAt: nowIso,
          notes: approverInfo.notes || null
        },
        logs: [
          ...(existing.logs || []),
          `[${nowIso}] Approval ${decision === 'approve' ? 'granted' : 'rejected'} by ${approverInfo.name} (${approverInfo.role}).`
        ],
        updatedAt: nowIso
      };
      runs[idx] = updatedRun;
      return { nextRecords: runs, result: { ok: true, run: updatedRun } };
    });
  }

  /**
   * Recovers runs left stuck in `running` from dead processes or expired TTL locks.
   */
  async recoverStaleRunLocks({ nowMs = Date.now(), forceBootMismatch = true } = {}) {
    return this.mutateCollection(COLLECTIONS.RUNS, (runs) => {
      const recovered = [];
      const nextRuns = runs.map((r) => {
        if (r.status !== 'running') return r;
        const lockExpMs = r.lockExpiresAt ? new Date(r.lockExpiresAt).getTime() : 0;
        const isExpired = lockExpMs <= nowMs;
        const isDeadBoot = forceBootMismatch && r.lockOwner && r.lockOwner !== this.processBootId;
        if (!isExpired && !isDeadBoot) return r;

        const nowIso = new Date(nowMs).toISOString();
        const attempts = Number(r.attemptCount) || 1;
        const maxAttempts = Number(r.maxAttempts) || 3;
        const canRetry = attempts < maxAttempts;
        const nextRetryAt = canRetry ? new Date(nowMs + 1000).toISOString() : null;

        const updated = {
          ...r,
          status: canRetry ? 'failed' : 'failed',
          lockOwner: null,
          lockToken: null,
          lockExpiresAt: null,
          nextRetryAt,
          recoveredAfterRestart: true,
          finishedAt: canRetry ? null : nowIso,
          error: canRetry
            ? 'Interrupted during previous server run (stale lock recovered for retry).'
            : 'Failed after exhausting max attempts during interrupted execution (stale lock recovered).',
          logs: [
            ...(r.logs || []),
            `[${nowIso}] Stale execution lock recovered (reason=${isDeadBoot ? 'server_restart' : 'lock_ttl_expired'}, retryScheduled=${canRetry}).`
          ],
          updatedAt: nowIso
        };
        recovered.push(updated);
        return updated;
      });
      return {
        nextRecords: recovered.length > 0 ? nextRuns : undefined,
        result: recovered
      };
    });
  }

  /**
   * Transitions expired awaiting_approval runs to skipped/expired cleanly so they never execute later.
   */
  async expireOverdueApprovals({ nowMs = Date.now() } = {}) {
    return this.mutateCollection(COLLECTIONS.RUNS, (runs) => {
      const expired = [];
      const nextRuns = runs.map((r) => {
        if (r.status !== 'awaiting_approval') return r;
        const expMs = r.approvalRequest?.expiresAt ? new Date(r.approvalRequest.expiresAt).getTime() : null;
        if (expMs === null || Number.isNaN(expMs) || nowMs <= expMs) return r;
        const nowIso = new Date(nowMs).toISOString();
        const updated = {
          ...r,
          status: 'skipped',
          finishedAt: nowIso,
          approvalRequest: {
            ...(r.approvalRequest || {}),
            decision: 'expired',
            decidedAt: nowIso
          },
          logs: [...(r.logs || []), `[${nowIso}] Approval request expired prior to startup recovery.`],
          updatedAt: nowIso
        };
        expired.push(updated);
        return updated;
      });
      return {
        nextRecords: expired.length > 0 ? nextRuns : undefined,
        result: expired
      };
    });
  }

  // ==================== OUTBOX STORAGE ====================
  async appendOutboxEvent(eventRecord) {
    return this.mutateCollection(COLLECTIONS.OUTBOX, (list) => {
      // Idempotent enqueue if eventKey is already queued or processed
      if (eventRecord.eventKey) {
        const dup = list.find((e) => e.eventKey === eventRecord.eventKey);
        if (dup) {
          return { nextRecords: undefined, result: dup };
        }
      }
      list.push(eventRecord);
      return { nextRecords: list, result: eventRecord };
    });
  }

  async listOutboxEvents(filterStatus = null) {
    const events = await this.readCollection(COLLECTIONS.OUTBOX);
    const list = Array.isArray(events) ? events : [];
    return filterStatus ? list.filter((e) => e.status === filterStatus) : list;
  }

  async claimOutboxEvent(eventId, nowMs = Date.now(), lockTtlMs = 30000) {
    return this.mutateCollection(COLLECTIONS.OUTBOX, (list) => {
      const idx = list.findIndex((e) => String(e.id) === String(eventId));
      if (idx === -1) return { nextRecords: undefined, result: null };
      const existing = list[idx];
      if (existing.status === 'processed') {
        return { nextRecords: undefined, result: null };
      }
      const lockExp = existing.lockExpiresAt ? new Date(existing.lockExpiresAt).getTime() : 0;
      if (existing.status === 'processing' && existing.lockOwner === this.processBootId && lockExp > nowMs) {
        return { nextRecords: undefined, result: null };
      }
      const nowIso = new Date(nowMs).toISOString();
      const claimed = {
        ...existing,
        status: 'processing',
        lockOwner: this.processBootId,
        lockExpiresAt: new Date(nowMs + lockTtlMs).toISOString(),
        attempts: (Number(existing.attempts) || 0) + 1,
        lastAttemptAt: nowIso
      };
      list[idx] = claimed;
      return { nextRecords: list, result: claimed };
    });
  }

  async updateOutboxEvent(eventId, patch) {
    return this.mutateCollection(COLLECTIONS.OUTBOX, (list) => {
      const idx = list.findIndex((e) => String(e.id) === String(eventId));
      if (idx === -1) return { nextRecords: undefined, result: null };
      const updated = { ...list[idx], ...patch };
      list[idx] = updated;
      return { nextRecords: list, result: updated };
    });
  }

  async recoverPendingOutboxEvents({ nowMs = Date.now() } = {}) {
    return this.mutateCollection(COLLECTIONS.OUTBOX, (list) => {
      let changed = false;
      const next = list.map((e) => {
        if (e.status !== 'processing') return e;
        const lockExp = e.lockExpiresAt ? new Date(e.lockExpiresAt).getTime() : 0;
        if (e.lockOwner !== this.processBootId || lockExp <= nowMs) {
          changed = true;
          return {
            ...e,
            status: 'pending',
            lockOwner: null,
            lockExpiresAt: null,
            recoveredAfterRestart: true
          };
        }
        return e;
      });
      return {
        nextRecords: changed ? next : undefined,
        result: next.filter((e) => e.status === 'pending')
      };
    });
  }
}

module.exports = {
  automationStore: new AutomationStore(),
  AutomationStore,
  COLLECTIONS
};
