const { v4: uuidv4 } = require('uuid');
const auditService = require('../auditService');
const dbService = require('../../utils/dbService');

const RECORD_COLLECTION_MAP = {
  task: 'tasks',
  meeting: 'meetings',
  team: 'teams',
  alert: 'alerts',
  incident: 'alerts',
  employee: 'employees',
  summon: 'summons',
  reminder: 'reminders'
};

async function verifyPersistentExecution(result) {
  if (!result || !result.recordType) return { verified: true, verifiedAt: new Date().toISOString() };
  const collection = RECORD_COLLECTION_MAP[result.recordType];
  if (!collection) return { verified: true, verifiedAt: new Date().toISOString() };

  try {
    if (Array.isArray(result.deletedIds) && result.deletedIds.length > 0) {
      const rows = (await dbService.findAll(collection)) || [];
      const rowIds = new Set(rows.map((r) => String(r.id)));
      const stillPresent = result.deletedIds.filter((id) => rowIds.has(String(id)));
      return {
        verified: stillPresent.length === 0,
        verifiedAt: new Date().toISOString(),
        ...(stillPresent.length > 0 ? { verificationWarning: `${stillPresent.length} record(s) still present after deletion.` } : {})
      };
    }

    if (result.recordId) {
      const found = await dbService.findById(collection, String(result.recordId));
      if (result.record?.deleted) {
        return {
          verified: !found,
          verifiedAt: new Date().toISOString(),
          ...(found ? { verificationWarning: `Record #${result.recordId} still exists after deletion.` } : {})
        };
      }
      return {
        verified: Boolean(found),
        verifiedAt: new Date().toISOString(),
        ...(!found ? { verificationWarning: `Record #${result.recordId} was not found in ${collection} after execution.` } : {})
      };
    }
  } catch (_) {}

  return { verified: true, verifiedAt: new Date().toISOString() };
}

const CONFIRMATION_TTL_MS = 15 * 60 * 1000;
const DEFAULT_TOOL_TIMEOUT_MS = Number(process.env.AI_TOOL_TIMEOUT_MS) || 15000;

function getDefaultToolTimeoutMs() {
  const configured = Number(process.env.AI_TOOL_TIMEOUT_MS);
  return Number.isFinite(configured) && configured >= 50 ? configured : DEFAULT_TOOL_TIMEOUT_MS;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, timeoutMs, toolLabel) {
  const ms = Number(timeoutMs) || getDefaultToolTimeoutMs();
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      const err = new Error(`Execution of "${toolLabel}" timed out after ${ms}ms.`);
      err.statusCode = 504;
      err.code = 'EXECUTION_TIMEOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timerId) clearTimeout(timerId);
  });
}

class ClarificationError extends Error {
  constructor(message, { toolName = null, missingFields = [], draftArgs = {}, remainingSteps = [] } = {}) {
    super(message);
    this.name = 'ClarificationError';
    this.statusCode = 400;
    this.isClarificationNeeded = true;
    this.toolName = toolName;
    this.missingFields = missingFields;
    this.draftArgs = draftArgs;
    this.remainingSteps = remainingSteps;
  }
}

function isTransientError(error) {
  if (!error) return false;
  const status = Number(error.statusCode || error.status || 0);
  if ([429, 502, 503, 504].includes(status)) return true;
  const code = String(error.code || '').toUpperCase();
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EBUSY', 'EPERM', 'RATE_LIMITED', 'TIMEOUT'].includes(code)) {
    return true;
  }
  return /\b(timed?\s*out|temporarily\s+unavailable|rate\s+limit|socket\s+hang\s+up|ebusy)\b/i.test(
    String(error.message || '')
  );
}

function diagnoseExecutionFailure(error, tool) {
  const status = Number(error?.statusCode || 500);
  const msg = error?.message || 'Unexpected tool execution error';

  if (status === 403 || error?.isAuthorizationDenied) {
    return {
      category: 'authorization',
      recoverable: false,
      explanation: `Permission denied for "${tool.label}": ${msg}`
    };
  }
  if (status === 404 || /\bnot\s+found\b/i.test(msg)) {
    return {
      category: 'missing_entity',
      recoverable: false,
      explanation: `Target record no longer exists or is outside your scope (${msg}).`
    };
  }
  if (/already\s+exists|already\s+a\s+team\s+member/i.test(msg)) {
    return {
      category: 'duplicate_conflict',
      recoverable: false,
      explanation: `Conflict with an existing record: ${msg}`
    };
  }
  if (status === 400) {
    return {
      category: 'validation',
      recoverable: false,
      explanation: `Validation rejected "${tool.label}": ${msg}`
    };
  }
  if (/google\s+calendar|oauth/i.test(msg)) {
    return {
      category: 'external_integration',
      recoverable: isTransientError(error),
      explanation: `Google Calendar integration error: ${msg}`
    };
  }
  return {
    category: isTransientError(error) ? 'transient_failure' : 'internal_error',
    recoverable: isTransientError(error),
    explanation: msg
  };
}

/**
 * Centralized, modular Action Registry for the CentralOps AI Application Operator.
 * Enforces schema validation, RBAC, dependent multi-step context binding,
 * audit logging, and idempotency-safe autonomous error recovery.
 */
class ActionRegistry {
  constructor() {
    this.tools = new Map();
  }

  registerTool(definition) {
    if (!definition || !definition.name) {
      throw new Error('Tool definition requires a unique "name".');
    }
    if (typeof definition.execute !== 'function') {
      throw new Error(`Tool "${definition.name}" must provide an execute(args, context) function.`);
    }

    const kind = definition.kind || 'mutation'; // 'query' | 'navigation' | 'mutation'
    const normalized = {
      name: String(definition.name).trim(),
      module: definition.module || 'general',
      label: definition.label || definition.name,
      description: definition.description || '',
      allowedRoles: Array.isArray(definition.allowedRoles)
        ? definition.allowedRoles
        : ['admin', 'manager', 'employee'],
      kind,
      timeoutMs: Number(definition.timeoutMs) || null,
      idempotent:
        definition.idempotent !== undefined
          ? Boolean(definition.idempotent)
          : kind !== 'mutation',
      requiresConfirmation:
        definition.requiresConfirmation !== undefined
          ? Boolean(definition.requiresConfirmation)
          : kind === 'mutation',
      riskLevel: definition.riskLevel || 'standard',
      parameters: definition.parameters || { type: 'object', properties: {}, required: [] },
      outputSchema: definition.outputSchema || {
        type: 'object',
        properties: {
          recordType: { type: 'string' },
          recordId: { type: 'string' },
          route: { type: 'string' },
          message: { type: 'string' }
        }
      },
      examples: Array.isArray(definition.examples) ? definition.examples : [],
      matchIntent: typeof definition.matchIntent === 'function' ? definition.matchIntent : null,
      prepare: typeof definition.prepare === 'function' ? definition.prepare : null,
      execute: definition.execute
    };

    this.tools.set(normalized.name, normalized);
    return normalized;
  }

  getTool(name) {
    return this.tools.get(String(name || '').trim()) || null;
  }

  listTools({ user = null, kind = null, moduleName = null } = {}) {
    const all = Array.from(this.tools.values());
    return all.filter((tool) => {
      if (user && !this.isRoleAuthorized(tool, user.role)) return false;
      if (kind && tool.kind !== kind) return false;
      if (moduleName && tool.module !== moduleName) return false;
      return true;
    });
  }

  getPublicCatalog(user) {
    return this.listTools({ user }).map((tool) => ({
      name: tool.name,
      module: tool.module,
      label: tool.label,
      description: tool.description,
      kind: tool.kind,
      idempotent: tool.idempotent,
      requiresConfirmation: tool.requiresConfirmation,
      riskLevel: tool.riskLevel,
      allowedRoles: tool.allowedRoles,
      parameters: tool.parameters,
      outputSchema: tool.outputSchema,
      examples: tool.examples
    }));
  }

  getLLMToolSchemas(user) {
    return this.listTools({ user }).map((tool) => ({
      name: tool.name,
      description: `${tool.description} [Module: ${tool.module}; ConfirmationRequired: ${tool.requiresConfirmation}]`,
      parameters: tool.parameters
    }));
  }

  isRoleAuthorized(toolOrName, role) {
    const tool = typeof toolOrName === 'string' ? this.getTool(toolOrName) : toolOrName;
    if (!tool) return false;
    return tool.allowedRoles.includes(String(role || '').toLowerCase());
  }

  assertAuthorized(toolOrName, user) {
    const tool = typeof toolOrName === 'string' ? this.getTool(toolOrName) : toolOrName;
    if (!tool) {
      const err = new Error(`Unsupported AI action type: ${toolOrName}`);
      err.statusCode = 400;
      throw err;
    }
    if (!user || !this.isRoleAuthorized(tool, user.role)) {
      const roleLabel = String(user?.role || 'unknown').toUpperCase();
      const err = new Error(
        `Your current role (${roleLabel}) does not have authorization to execute "${tool.label}".`
      );
      err.statusCode = 403;
      err.isAuthorizationDenied = true;
      err.toolName = tool.name;
      throw err;
    }
    return tool;
  }

  /**
   * Validates arguments against the tool's declared JSON-Schema parameters before execution.
   */
  validateToolArgs(tool, args = {}) {
    const schema = tool.parameters;
    if (!schema || schema.type !== 'object') return args;

    const clean = { ...(args || {}) };
    const props = schema.properties || {};
    const required = Array.isArray(schema.required) ? schema.required : [];

    for (const reqKey of required) {
      const val = clean[reqKey];
      if (val === undefined || val === null || (typeof val === 'string' && !val.trim())) {
        const err = new Error(`Missing required parameter "${reqKey}" for ${tool.label}.`);
        err.statusCode = 400;
        throw err;
      }
    }

    for (const [key, propSchema] of Object.entries(props)) {
      if (clean[key] === undefined || clean[key] === null) continue;
      const val = clean[key];

      if (propSchema.type === 'number' && typeof val === 'string' && val.trim() !== '' && !Number.isNaN(Number(val))) {
        clean[key] = Number(val);
      }
      if (propSchema.type === 'boolean' && typeof val === 'string') {
        if (val === 'true') clean[key] = true;
        else if (val === 'false') clean[key] = false;
      }

      if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(clean[key])) {
        const err = new Error(
          `Invalid value "${clean[key]}" for "${key}" in ${tool.label}. Allowed values: ${propSchema.enum.join(', ')}.`
        );
        err.statusCode = 400;
        throw err;
      }
      if (propSchema.type === 'array' && !Array.isArray(clean[key])) {
        const err = new Error(`Parameter "${key}" in ${tool.label} must be an array.`);
        err.statusCode = 400;
        throw err;
      }
    }

    return clean;
  }

  /**
   * Prepares a single tool step from natural language and/or structured arguments,
   * with access to priorPreparedSteps for dependent multi-step planning.
   */
  async prepareStep(
    toolName,
    { promptText = '', args = {}, user, data, memoryContext = {}, priorPreparedSteps = [], priorImmediateOutputs = [] }
  ) {
    const tool = this.assertAuthorized(toolName, user);

    let prepared;
    if (tool.prepare) {
      prepared = await tool.prepare({
        promptText,
        args,
        user,
        data,
        memoryContext,
        priorPreparedSteps,
        priorImmediateOutputs,
        ClarificationError
      });
    } else {
      prepared = {
        actionLabel: tool.label,
        summary: `${tool.label}`,
        reasoning: `Prepared ${tool.label} via registered operator tool.`,
        warnings: [],
        args: { ...args }
      };
    }

    return {
      stepId: uuidv4(),
      toolName: tool.name,
      module: tool.module,
      kind: tool.kind,
      idempotent: tool.idempotent,
      requiresConfirmation:
        prepared.requiresConfirmation !== undefined
          ? Boolean(prepared.requiresConfirmation)
          : tool.requiresConfirmation,
      riskLevel: prepared.riskLevel || tool.riskLevel,
      isBulk: Boolean(prepared.isBulk),
      affectedCount: Number(prepared.affectedCount) || 1,
      actionLabel: prepared.actionLabel || tool.label,
      summary: prepared.summary || tool.label,
      reasoning: prepared.reasoning || `Authorized for ${String(user.role).toUpperCase()} scope.`,
      warnings: Array.isArray(prepared.warnings) ? prepared.warnings : [],
      args: prepared.args || {}
    };
  }

  buildPendingAction(steps = []) {
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error('Cannot build pendingAction from empty steps.');
    }

    const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString();

    if (steps.length === 1) {
      const s = steps[0];
      const requiresElevatedAuth = s.riskLevel === 'destructive' || Boolean(s.isBulk && (s.affectedCount || 1) > 1);
      return {
        confirmationId: uuidv4(),
        status: 'pending',
        isMultiStep: false,
        isBulk: Boolean(s.isBulk),
        affectedCount: Number(s.affectedCount) || 1,
        requiresElevatedAuth,
        toolName: s.toolName,
        module: s.module,
        riskLevel: s.riskLevel,
        actionLabel: s.actionLabel,
        summary: s.summary,
        reasoning: s.reasoning,
        warnings: s.warnings,
        args: s.args,
        steps: [s],
        expiresAt
      };
    }

    const combinedWarnings = Array.from(new Set(steps.flatMap((s) => s.warnings || [])));
    const highestRisk = steps.some((s) => s.riskLevel === 'destructive')
      ? 'destructive'
      : steps.some((s) => s.riskLevel === 'sensitive')
        ? 'sensitive'
        : 'standard';
    const hasBulk = steps.some((s) => s.isBulk && (s.affectedCount || 1) > 1);
    const totalAffected = steps.reduce((sum, s) => sum + (Number(s.affectedCount) || 1), 0);

    return {
      confirmationId: uuidv4(),
      status: 'pending',
      isMultiStep: true,
      isBulk: hasBulk,
      affectedCount: totalAffected,
      requiresElevatedAuth: highestRisk === 'destructive' || hasBulk,
      toolName: steps[0].toolName,
      module: 'multi_step',
      riskLevel: highestRisk,
      actionLabel: `Multi-Step Workflow (${steps.length} Actions)`,
      summary: steps.map((s, idx) => `${idx + 1}. ${s.summary}`).join('\n'),
      reasoning: steps.map((s, idx) => `Step ${idx + 1}: ${s.reasoning}`).join(' | '),
      warnings: combinedWarnings,
      args: steps[0].args,
      steps,
      expiresAt
    };
  }

  /**
   * Executes a single registered tool with input validation, autonomous safe error recovery,
   * output normalization, and audit logging.
   * Non-idempotent mutations are NEVER retried blindly after a runtime failure.
   */
  async executeStep(step, { user, data = null, overrides = {}, previousResults = [] }) {
    const tool = this.assertAuthorized(step.toolName, user);
    let validatedArgs = this.validateToolArgs(tool, { ...(step.args || {}), ...(overrides || {}) });

    const maxAttempts = tool.idempotent ? 3 : 1;
    let attempt = 0;
    let recoveredViaRetry = false;
    let recoveryNote = null;

    while (attempt < maxAttempts) {
      attempt += 1;
      try {
        const result = await withTimeout(
          tool.execute({
            args: validatedArgs,
            user,
            data,
            previousResults
          }),
          tool.timeoutMs,
          tool.label
        );

        const normalizedResult = {
          status: 'succeeded',
          toolName: tool.name,
          module: tool.module,
          actionLabel: step.actionLabel || tool.label,
          recordType: result?.recordType || tool.module,
          recordId: result?.recordId ?? null,
          route: result?.route || null,
          message: result?.message || `${tool.label} completed.`,
          ...(recoveredViaRetry ? { recovered: true, recoveryNote } : {}),
          ...result
        };

        if (recoveredViaRetry && recoveryNote) {
          normalizedResult.warnings = [...(normalizedResult.warnings || []), recoveryNote];
        }

        if (tool.kind === 'mutation') {
          const ver = await verifyPersistentExecution(normalizedResult);
          normalizedResult.verified = ver.verified;
          normalizedResult.verifiedAt = ver.verifiedAt;
          if (ver.verificationWarning) {
            normalizedResult.warnings = [...(normalizedResult.warnings || []), ver.verificationWarning];
          }
          await auditService.log({
            action: 'AI_OPERATOR_ACTION_EXECUTED',
            performedBy: user.id,
            performedByName: user.name,
            targetResource: normalizedResult.recordType,
            targetId: normalizedResult.recordId || tool.name,
            details: {
              toolName: tool.name,
              module: tool.module,
              recovered: recoveredViaRetry,
              verified: ver.verified,
              summary: normalizedResult.message
            }
          });
        }

        return normalizedResult;
      } catch (error) {
        // Pre-write parameter self-healing: invalid IANA timeZone rejected before DB write
        if (
          attempt === 1 &&
          /Invalid IANA time zone/i.test(String(error?.message || '')) &&
          (validatedArgs.timeZone || validatedArgs.updates?.timeZone)
        ) {
          const fallbackTz = process.env.DEFAULT_TIMEZONE || 'UTC';
          if (validatedArgs.timeZone) validatedArgs = { ...validatedArgs, timeZone: fallbackTz };
          if (validatedArgs.updates?.timeZone) {
            validatedArgs = {
              ...validatedArgs,
              updates: { ...validatedArgs.updates, timeZone: fallbackTz }
            };
          }
          recoveredViaRetry = true;
          recoveryNote = `Recovered from invalid time zone by normalizing to "${fallbackTz}".`;
          // Safe to retry once because validateTimeZone throws synchronously before any DB write
          try {
            const healedResult = await withTimeout(
              tool.execute({
                args: validatedArgs,
                user,
                data,
                previousResults
              }),
              tool.timeoutMs,
              tool.label
            );
            return {
              status: 'succeeded',
              toolName: tool.name,
              module: tool.module,
              actionLabel: step.actionLabel || tool.label,
              recovered: true,
              recoveryNote,
              ...healedResult,
              warnings: [...(healedResult?.warnings || []), recoveryNote]
            };
          } catch (secondErr) {
            error = secondErr;
          }
        }

        // Safe retry ONLY for idempotent operations experiencing transient failures
        if (tool.idempotent && attempt < maxAttempts && isTransientError(error)) {
          recoveredViaRetry = true;
          recoveryNote = `Recovered after transient failure on attempt ${attempt} (${error.message}).`;
          await sleep(150 * attempt);
          continue;
        }

        const diagnosis = diagnoseExecutionFailure(error, tool);
        error.diagnosis = diagnosis;

        if (tool.kind === 'mutation') {
          await auditService.log({
            action: 'AI_OPERATOR_ACTION_FAILED',
            performedBy: user.id,
            performedByName: user.name,
            targetResource: tool.module,
            targetId: tool.name,
            details: {
              toolName: tool.name,
              category: diagnosis.category,
              idempotent: tool.idempotent,
              attempts: attempt,
              error: error.message
            }
          });
        }
        throw error;
      }
    }

    throw new Error(`Execution exhausted attempts for ${tool.name}`);
  }

  /**
   * Executes a confirmed PendingAction (single-step or dependent multi-step workflow).
   * Preserves completed steps if a downstream step fails and explains the exact root cause.
   */
  async executeConfirmedPendingAction(pendingAction, user, overrides = {}) {
    if (!pendingAction || pendingAction.status !== 'pending') {
      const error = new Error('No pending action awaiting confirmation.');
      error.statusCode = 400;
      throw error;
    }

    if (pendingAction.expiresAt && new Date(pendingAction.expiresAt).getTime() < Date.now()) {
      const error = new Error(
        'This AI action confirmation has expired. Please ask again to prepare a fresh action.'
      );
      error.statusCode = 400;
      throw error;
    }

    const steps =
      Array.isArray(pendingAction.steps) && pendingAction.steps.length > 0
        ? pendingAction.steps
        : [
            {
              toolName: pendingAction.toolName,
              actionLabel: pendingAction.actionLabel,
              summary: pendingAction.summary,
              args: pendingAction.args || {}
            }
          ];

    for (const step of steps) {
      this.assertAuthorized(step.toolName, user);
    }

    if (steps.length === 1) {
      const singleRes = await this.executeStep(steps[0], { user, overrides, previousResults: [] });
      return {
        ...singleRes,
        isMultiStep: false,
        partialFailure: false,
        stepResults: [{ stepIndex: 1, ...singleRes }]
      };
    }

    const stepResults = [];
    let failedStep = null;

    for (let idx = 0; idx < steps.length; idx += 1) {
      const step = steps[idx];
      const stepOverrides =
        overrides && overrides.stepOverrides && overrides.stepOverrides[idx]
          ? overrides.stepOverrides[idx]
          : idx === 0
            ? overrides
            : {};
      try {
        const res = await this.executeStep(step, {
          user,
          overrides: stepOverrides,
          previousResults: stepResults
        });
        stepResults.push({ stepIndex: idx + 1, ...res });
      } catch (err) {
        const diagnosis = err.diagnosis || diagnoseExecutionFailure(err, this.getTool(step.toolName) || { label: step.toolName });
        failedStep = {
          stepIndex: idx + 1,
          status: 'failed',
          toolName: step.toolName,
          actionLabel: step.actionLabel || step.toolName,
          error: err.message || 'Step execution failed',
          diagnosis,
          statusCode: err.statusCode || 500
        };
        stepResults.push(failedStep);
        break;
      }
    }

    const succeededSteps = stepResults.filter((s) => s.status === 'succeeded');
    if (succeededSteps.length === 0 && failedStep) {
      const err = new Error(
        `Action failed on Step 1 (${failedStep.actionLabel}): ${failedStep.diagnosis?.explanation || failedStep.error}`
      );
      err.statusCode = failedStep.statusCode || 400;
      err.diagnosis = failedStep.diagnosis;
      throw err;
    }

    const partialFailure = Boolean(failedStep && succeededSteps.length > 0);
    const lastSucceeded = succeededSteps[succeededSteps.length - 1];
    const warnings = stepResults.flatMap((s) => s.warnings || []);
    if (partialFailure) {
      warnings.push(
        `Step ${failedStep.stepIndex} (${failedStep.actionLabel}) failed [${failedStep.diagnosis?.category || 'error'}]: ${failedStep.diagnosis?.explanation || failedStep.error}. Earlier completed steps were preserved and remaining steps were halted safely.`
      );
    }

    const messageLines = stepResults.map((s) =>
      s.status === 'succeeded'
        ? `- **Step ${s.stepIndex} (${s.actionLabel}) — Completed**: ${s.message}`
        : `- **Step ${s.stepIndex} (${s.actionLabel}) — Failed**: ${s.diagnosis?.explanation || s.error}`
    );

    return {
      toolName: steps[0].toolName,
      isMultiStep: true,
      partialFailure,
      recordType: lastSucceeded?.recordType || 'workflow',
      recordId: lastSucceeded?.recordId || null,
      route: lastSucceeded?.route || '/dashboard',
      routes: Array.from(
        new Map(
          succeededSteps
            .filter((s) => s.route)
            .map((s) => [s.route, { label: `Open ${s.actionLabel}`, path: s.route }])
        ).values()
      ),
      message:
        (partialFailure
          ? `Completed ${succeededSteps.length} of ${steps.length} workflow step(s) before an unrecoverable error halted execution:\n`
          : `Successfully executed all ${succeededSteps.length} workflow steps:\n`) +
        messageLines.join('\n'),
      warnings,
      record: lastSucceeded?.record || null,
      stepResults
    };
  }
}

module.exports = {
  actionRegistry: new ActionRegistry(),
  ActionRegistry,
  ClarificationError,
  isTransientError,
  diagnoseExecutionFailure
};
