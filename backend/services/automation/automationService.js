const { v4: uuidv4 } = require('uuid');
const auditService = require('../auditService');
const scopedContextService = require('../ai/scopedContextService');
const { automationStore } = require('./automationStore');
const {
  SUPPORTED_TRIGGERS,
  ACTION_REGISTRY,
  isValidTimeZone,
  validateCronExpression,
  computeNextRunAt
} = require('./automationRegistry');

const TRIGGER_TYPES = ['scheduled', 'event', 'threshold'];
const APPROVAL_LEVELS = ['auto', 'manager_approval', 'admin_approval'];
const SCOPES = ['organization', 'department', 'team'];

const INITIAL_AUTOMATION_TEMPLATES = [
  {
    templateId: 'critical_incident_sla_manager_notify',
    name: 'Notify Managers on Critical Incident Approaching SLA',
    description: 'Notify responsible managers whenever a critical active incident enters approaching-SLA state.',
    triggerType: 'threshold',
    triggerConfig: { metric: 'sla_approaching', pollIntervalMinutes: 5 },
    conditions: { severity: ['critical'] },
    actions: [
      {
        type: 'notify_managers',
        config: {
          priority: 'critical',
          title: 'Critical Incident Approaching SLA Deadline',
          messagePrefix: 'Immediate triage required —'
        }
      }
    ],
    approvalLevel: 'auto',
    dedupeWindowMinutes: 60
  },
  {
    templateId: 'escalate_unresolved_breached_incident',
    name: 'Escalate Unresolved SLA-Breached Incidents',
    description: 'Escalate active incidents that remain unresolved past SLA breach thresholds (requires manager/admin approval).',
    triggerType: 'threshold',
    triggerConfig: { metric: 'sla_breached', pollIntervalMinutes: 10 },
    conditions: { severity: ['high', 'critical'], minMinutesPastDeadline: 15, maxEscalationLevel: 3 },
    actions: [
      {
        type: 'escalate_incident',
        requiresApproval: true,
        config: { reason: 'Unresolved past configured SLA breach threshold', maxEscalationLevel: 3 }
      }
    ],
    approvalLevel: 'manager_approval',
    dedupeWindowMinutes: 120
  },
  {
    templateId: 'overdue_tasks_manager_notify',
    name: 'Notify Managers About Overdue Tasks',
    description: 'Alert responsible managers when high or critical tasks become overdue.',
    triggerType: 'threshold',
    triggerConfig: { metric: 'overdue_tasks', pollIntervalMinutes: 30 },
    conditions: { priority: ['high', 'critical'] },
    actions: [
      {
        type: 'notify_managers',
        config: { priority: 'high', title: 'Overdue Tasks Alert' }
      }
    ],
    approvalLevel: 'auto',
    dedupeWindowMinutes: 240
  },
  {
    templateId: 'upcoming_task_deadlines_employee_notify',
    name: 'Notify Employees About Upcoming Task Deadlines',
    description: 'Remind assignees when active tasks are due within 24 hours.',
    triggerType: 'threshold',
    triggerConfig: { metric: 'upcoming_task_deadlines', pollIntervalMinutes: 60, hoursUntilDeadline: 24 },
    conditions: { hoursUntilDeadline: 24 },
    actions: [
      {
        type: 'notify_assignees',
        config: { priority: 'high', title: 'Upcoming Task Deadline (Within 24h)' }
      }
    ],
    approvalLevel: 'auto',
    dedupeWindowMinutes: 360
  },
  {
    templateId: 'recurring_incidents_area_manager_notify',
    name: 'Detect Repeated Incidents by Operational Area',
    description: 'Detect recurring incident clusters in the same operational area and alert the responsible manager.',
    triggerType: 'threshold',
    triggerConfig: { metric: 'recurring_incidents', pollIntervalMinutes: 30, minOccurrences: 2 },
    conditions: { minOccurrences: 2 },
    actions: [
      {
        type: 'notify_managers',
        config: { priority: 'high', title: 'Recurring Incident Cluster Detected' }
      }
    ],
    approvalLevel: 'auto',
    dedupeWindowMinutes: 360
  },
  {
    templateId: 'scheduled_operational_summary',
    name: 'Generate Scheduled Operational Summary',
    description: 'Generate an executive/department operational intelligence summary daily at 09:00 and deliver to authorized leads.',
    triggerType: 'scheduled',
    triggerConfig: { dailyAt: '09:00' },
    conditions: {},
    actions: [
      {
        type: 'generate_operational_summary',
        config: { reportType: 'executive_summary', useAiSummary: false }
      }
    ],
    approvalLevel: 'auto',
    dedupeWindowMinutes: 720
  }
];

class AutomationService {
  getRegistryMetadata() {
    return {
      triggers: SUPPORTED_TRIGGERS,
      actions: Object.values(ACTION_REGISTRY).map((a) => ({
        type: a.type,
        label: a.label,
        highImpact: a.highImpact,
        allowedRoles: a.allowedRoles
      })),
      templates: INITIAL_AUTOMATION_TEMPLATES
    };
  }

  async _getManagerScope(user) {
    const scoped = await scopedContextService.loadScopedWorkspaceData(user);
    const allowedDepts = new Set(
      [
        ...(scoped.departments || []).map((d) => String(d.name).toLowerCase()),
        ...(scoped.employees || []).map((e) => String(e.department || '').toLowerCase()).filter(Boolean)
      ]
    );
    const allowedUserIds = new Set((scoped.employees || []).map((e) => String(e.userId)));
    allowedUserIds.add(String(user.id));
    return { scoped, allowedDepts, allowedUserIds };
  }

  async _validateAndNormalizeRule(payload, actorUser, existingRule = null) {
    if (!actorUser || !['admin', 'manager'].includes(actorUser.role)) {
      const err = new Error('Employees are not authorized to configure organization or department automations.');
      err.statusCode = 403;
      throw err;
    }

    const name = String(payload.name ?? existingRule?.name ?? '').trim();
    if (!name || name.length > 140) {
      const err = new Error('Automation rule name is required (max 140 characters).');
      err.statusCode = 400;
      throw err;
    }

    const triggerType = String(payload.triggerType ?? existingRule?.triggerType ?? '').toLowerCase().trim();
    if (!TRIGGER_TYPES.includes(triggerType)) {
      const err = new Error(`Invalid triggerType "${triggerType}". Allowed: ${TRIGGER_TYPES.join(', ')}.`);
      err.statusCode = 400;
      throw err;
    }

    const timezone = String(payload.timezone ?? existingRule?.timezone ?? 'Asia/Kolkata').trim();
    if (!isValidTimeZone(timezone)) {
      const err = new Error(`Invalid IANA timezone "${timezone}".`);
      err.statusCode = 400;
      throw err;
    }

    const triggerConfig = payload.triggerConfig ?? existingRule?.triggerConfig ?? {};
    if (typeof triggerConfig !== 'object' || triggerConfig === null || Array.isArray(triggerConfig)) {
      const err = new Error('triggerConfig must be a valid JSON object.');
      err.statusCode = 400;
      throw err;
    }

    if (triggerType === 'event') {
      if (!triggerConfig.eventType || !SUPPORTED_TRIGGERS.event.supportedEvents.includes(triggerConfig.eventType)) {
        const err = new Error(
          `Event trigger requires a valid eventType (${SUPPORTED_TRIGGERS.event.supportedEvents.join(', ')}).`
        );
        err.statusCode = 400;
        throw err;
      }
    } else if (triggerType === 'threshold') {
      if (!triggerConfig.metric || !SUPPORTED_TRIGGERS.threshold.supportedMetrics.includes(triggerConfig.metric)) {
        const err = new Error(
          `Threshold trigger requires a valid metric (${SUPPORTED_TRIGGERS.threshold.supportedMetrics.join(', ')}).`
        );
        err.statusCode = 400;
        throw err;
      }
    } else if (triggerType === 'scheduled') {
      const hasInterval = Number(triggerConfig.intervalMinutes) > 0;
      const hasDaily = /^\d{1,2}:\d{2}$/.test(String(triggerConfig.dailyAt || ''));
      const hasWeekly =
        triggerConfig.weeklyAt &&
        Number.isInteger(Number(triggerConfig.weeklyAt.dayOfWeek)) &&
        /^\d{1,2}:\d{2}$/.test(String(triggerConfig.weeklyAt.time || ''));
      const hasCron = triggerConfig.cronExpression && validateCronExpression(triggerConfig.cronExpression);
      if (!hasInterval && !hasDaily && !hasWeekly && !hasCron) {
        const err = new Error(
          'Scheduled trigger requires a valid intervalMinutes, dailyAt (HH:MM), weeklyAt, or 5-field cronExpression.'
        );
        err.statusCode = 400;
        throw err;
      }
      if (hasDaily) {
        const [, h, m] = String(triggerConfig.dailyAt).match(/^(\d{1,2}):(\d{2})$/);
        if (Number(h) > 23 || Number(m) > 59) {
          const err = new Error('dailyAt hour must be 0-23 and minute 0-59.');
          err.statusCode = 400;
          throw err;
        }
      }
    }

    const actions = payload.actions ?? existingRule?.actions;
    if (!Array.isArray(actions) || actions.length === 0) {
      const err = new Error('Automation rule must define at least one valid registered action.');
      err.statusCode = 400;
      throw err;
    }

    let includesHighImpact = false;
    const normalizedActions = actions.map((act) => {
      if (!act || typeof act !== 'object' || !act.type || !ACTION_REGISTRY[act.type]) {
        const err = new Error(`Unsupported automation action "${act?.type || 'unknown'}".`);
        err.statusCode = 400;
        throw err;
      }
      const def = ACTION_REGISTRY[act.type];
      if (!def.allowedRoles.includes(actorUser.role)) {
        const err = new Error(`Role "${actorUser.role}" cannot configure action "${act.type}".`);
        err.statusCode = 403;
        throw err;
      }
      if (def.highImpact || act.requiresApproval) includesHighImpact = true;
      return {
        type: def.type,
        requiresApproval: Boolean(act.requiresApproval || def.highImpact),
        config: act.config && typeof act.config === 'object' ? { ...act.config } : {}
      };
    });

    const scopeRaw = String(
      payload.scope ?? existingRule?.scope ?? (actorUser.role === 'admin' ? 'organization' : 'department')
    ).toLowerCase();
    if (!SCOPES.includes(scopeRaw)) {
      const err = new Error(`Invalid scope "${scopeRaw}". Allowed: ${SCOPES.join(', ')}.`);
      err.statusCode = 400;
      throw err;
    }

    let department = payload.department !== undefined ? payload.department : existingRule?.department || null;
    if (actorUser.role === 'manager') {
      if (scopeRaw === 'organization') {
        const err = new Error('Managers cannot create organization-wide automations; use department or team scope.');
        err.statusCode = 403;
        throw err;
      }
      const { allowedDepts, allowedUserIds } = await this._getManagerScope(actorUser);
      if (!department && allowedDepts.size > 0) {
        const firstDept = (await scopedContextService.loadScopedWorkspaceData(actorUser)).departments?.[0]?.name;
        department = firstDept || null;
      }
      if (!department || (allowedDepts.size > 0 && !allowedDepts.has(String(department).trim().toLowerCase()))) {
        const err = new Error('Managers can only configure automations within their authorized department.');
        err.statusCode = 403;
        throw err;
      }
      // Validate condition.department and notify_users targets stay within manager scope
      const condDept = payload.conditions?.department;
      if (condDept && allowedDepts.size > 0 && !allowedDepts.has(String(condDept).trim().toLowerCase())) {
        const err = new Error('Managers cannot target conditions outside their authorized department.');
        err.statusCode = 403;
        throw err;
      }
      for (const act of normalizedActions) {
        if (act.type === 'notify_users' && Array.isArray(act.config?.userIds)) {
          const invalidTarget = act.config.userIds.find((uid) => !allowedUserIds.has(String(uid)));
          if (invalidTarget) {
            const err = new Error(`Manager cannot target user ID "${invalidTarget}" outside their authorized team.`);
            err.statusCode = 403;
            throw err;
          }
        }
      }
    }

    let approvalLevel = String(payload.approvalLevel ?? existingRule?.approvalLevel ?? (includesHighImpact ? 'manager_approval' : 'auto'));
    if (!APPROVAL_LEVELS.includes(approvalLevel)) {
      const err = new Error(`Invalid approvalLevel "${approvalLevel}". Allowed: ${APPROVAL_LEVELS.join(', ')}.`);
      err.statusCode = 400;
      throw err;
    }
    if (includesHighImpact && approvalLevel === 'auto' && payload.allowAutoHighImpact !== true) {
      // High-impact mutations (like escalation) default to approval-required unless explicitly authorized
      if (actorUser.role !== 'admin') {
        approvalLevel = 'manager_approval';
      }
    }

    const rawRetry = payload.retryPolicy ?? existingRule?.retryPolicy ?? {};
    const retryPolicy = {
      maxAttempts: Math.min(5, Math.max(1, Number(rawRetry.maxAttempts) || 3)),
      baseDelayMs: Math.min(60000, Math.max(100, Number(rawRetry.baseDelayMs) || 1000)),
      maxDelayMs: Math.min(300000, Math.max(500, Number(rawRetry.maxDelayMs) || 30000)),
      timeoutMs: Math.min(60000, Math.max(50, Number(rawRetry.timeoutMs) || 10000))
    };

    const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : existingRule ? existingRule.enabled : true;
    const nextRunAt =
      triggerType === 'event'
        ? null
        : computeNextRunAt(triggerConfig, timezone, Date.now());

    return {
      name,
      description: String(payload.description ?? existingRule?.description ?? '').trim().slice(0, 500),
      enabled,
      scope: scopeRaw,
      department: department ? String(department).trim() : null,
      triggerType,
      triggerConfig: { ...triggerConfig },
      conditions: payload.conditions && typeof payload.conditions === 'object' ? { ...payload.conditions } : existingRule?.conditions || {},
      actions: normalizedActions,
      timezone,
      approvalLevel,
      allowSelfApproval: Boolean(payload.allowSelfApproval ?? existingRule?.allowSelfApproval ?? false),
      dedupeWindowMinutes: Math.min(1440, Math.max(1, Number(payload.dedupeWindowMinutes ?? existingRule?.dedupeWindowMinutes ?? 60))),
      retryPolicy,
      source: payload.source || existingRule?.source || 'manual',
      nextRunAt
    };
  }

  async createRule(payload, actorUser) {
    const normalized = await this._validateAndNormalizeRule(payload, actorUser, null);
    const nowIso = new Date().toISOString();
    const record = {
      id: payload.id || uuidv4(),
      ...normalized,
      createdBy: String(actorUser.id),
      createdByName: actorUser.name,
      createdByRole: actorUser.role,
      lastRunAt: null,
      lastStatus: null,
      modificationHistory: [
        {
          at: nowIso,
          by: String(actorUser.id),
          byName: actorUser.name,
          byRole: actorUser.role,
          action: 'created',
          summary: `Created ${normalized.triggerType} rule (${normalized.scope})`
        }
      ]
    };

    const saved = await automationStore.createRule(record);
    await auditService.log({
      action: 'AUTOMATION_RULE_CREATED',
      performedBy: actorUser.id,
      performedByName: actorUser.name,
      targetResource: 'automation_rules',
      targetId: saved.id,
      details: { name: saved.name, triggerType: saved.triggerType, scope: saved.scope, department: saved.department }
    });
    return saved;
  }

  async assertCanAccessRule(rule, user) {
    if (!user) {
      const err = new Error('Authentication required');
      err.statusCode = 401;
      throw err;
    }
    if (user.role === 'admin') return true;
    if (user.role === 'employee') {
      const err = new Error('Employees are not authorized to manage or inspect workspace automation rules.');
      err.statusCode = 403;
      throw err;
    }
    const { allowedDepts } = await this._getManagerScope(user);
    if (rule.scope === 'organization') {
      const err = new Error('Managers cannot manage organization-wide automation rules.');
      err.statusCode = 403;
      throw err;
    }
    if (
      String(rule.createdBy) === String(user.id) ||
      (rule.department && allowedDepts.has(String(rule.department).toLowerCase()))
    ) {
      return true;
    }
    const err = new Error('You do not have authorization to access this automation rule.');
    err.statusCode = 403;
    throw err;
  }

  async listRulesForUser(user) {
    if (!user || user.role === 'employee') {
      return [];
    }
    const rules = await automationStore.listRules();
    if (user.role === 'admin') return rules;
    const { allowedDepts } = await this._getManagerScope(user);
    return rules.filter(
      (r) =>
        r.scope !== 'organization' &&
        (String(r.createdBy) === String(user.id) ||
          (r.department && allowedDepts.has(String(r.department).toLowerCase())))
    );
  }

  async getRuleByIdForUser(ruleId, user) {
    const rule = await automationStore.getRuleById(ruleId);
    if (!rule) {
      const err = new Error(`Automation rule "${ruleId}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    await this.assertCanAccessRule(rule, user);
    return rule;
  }

  async updateRule(ruleId, updates, actorUser) {
    const existing = await this.getRuleByIdForUser(ruleId, actorUser);
    const normalized = await this._validateAndNormalizeRule(updates, actorUser, existing);
    const entry = {
      at: new Date().toISOString(),
      by: String(actorUser.id),
      byName: actorUser.name,
      byRole: actorUser.role,
      action: 'updated',
      summary: `Updated fields: ${Object.keys(updates || {}).join(', ') || 'rule configuration'}`
    };

    const updated = await automationStore.updateRule(ruleId, {
      ...normalized,
      modificationHistory: [...(existing.modificationHistory || []), entry]
    });

    await auditService.log({
      action: 'AUTOMATION_RULE_UPDATED',
      performedBy: actorUser.id,
      performedByName: actorUser.name,
      targetResource: 'automation_rules',
      targetId: ruleId,
      details: { updates: Object.keys(updates || {}), enabled: updated.enabled }
    });
    return updated;
  }

  async toggleRule(ruleId, enabled, actorUser) {
    const existing = await this.getRuleByIdForUser(ruleId, actorUser);
    const nextEnabled = Boolean(enabled);
    const nextRunAt =
      nextEnabled && existing.triggerType !== 'event'
        ? computeNextRunAt(existing.triggerConfig, existing.timezone, Date.now())
        : existing.nextRunAt;

    const updated = await automationStore.updateRule(ruleId, {
      enabled: nextEnabled,
      nextRunAt,
      modificationHistory: [
        ...(existing.modificationHistory || []),
        {
          at: new Date().toISOString(),
          by: String(actorUser.id),
          byName: actorUser.name,
          byRole: actorUser.role,
          action: nextEnabled ? 'enabled' : 'disabled',
          summary: `Rule ${nextEnabled ? 'enabled' : 'disabled'} by ${actorUser.name}`
        }
      ]
    });

    await auditService.log({
      action: 'AUTOMATION_RULE_TOGGLED',
      performedBy: actorUser.id,
      performedByName: actorUser.name,
      targetResource: 'automation_rules',
      targetId: ruleId,
      details: { enabled: nextEnabled }
    });
    return updated;
  }

  async deleteRule(ruleId, actorUser) {
    const existing = await this.getRuleByIdForUser(ruleId, actorUser);
    if (actorUser.role !== 'admin' && String(existing.createdBy) !== String(actorUser.id)) {
      const err = new Error('Managers can only delete automation rules they created.');
      err.statusCode = 403;
      throw err;
    }
    await automationStore.deleteRule(ruleId);
    await auditService.log({
      action: 'AUTOMATION_RULE_DELETED',
      performedBy: actorUser.id,
      performedByName: actorUser.name,
      targetResource: 'automation_rules',
      targetId: ruleId,
      details: { name: existing.name }
    });
    return { deleted: true, id: ruleId };
  }
}

module.exports = {
  automationService: new AutomationService(),
  INITIAL_AUTOMATION_TEMPLATES,
  TRIGGER_TYPES,
  APPROVAL_LEVELS,
  SCOPES
};
