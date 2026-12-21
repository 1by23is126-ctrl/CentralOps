const { automationService, INITIAL_AUTOMATION_TEMPLATES } = require('../../automation/automationService');
const { automationStore } = require('../../automation/automationStore');
const { resolveDepartment } = require('../nlEntityResolver');

/**
 * Maps natural-language automation requests safely onto registered trigger, condition,
 * and action templates — never generating arbitrary executable code.
 */
function draftRuleFromPrompt(promptText, args = {}, data = {}, user = null) {
  const lower = String(promptText || '').toLowerCase();
  const department = args.department || resolveDepartment(promptText, data) || (user?.role === 'manager' ? data.departments?.[0]?.name || null : null);
  const scope = args.scope || (user?.role === 'manager' ? 'department' : department ? 'department' : 'organization');

  // If structured parameters were explicitly passed by LLM / tool args
  if (args.triggerType && Array.isArray(args.actions) && args.actions.length > 0) {
    return {
      name: String(args.name || 'Custom Operational Automation').trim().slice(0, 140),
      description: String(args.description || promptText || '').trim().slice(0, 500),
      triggerType: args.triggerType,
      triggerConfig: args.triggerConfig || {},
      conditions: { ...(args.conditions || {}), ...(department ? { department } : {}) },
      actions: args.actions,
      timezone: args.timezone || 'Asia/Kolkata',
      approvalLevel: args.approvalLevel || (args.actions.some((a) => a.type === 'escalate_incident') ? 'manager_approval' : 'auto'),
      scope,
      department,
      source: 'ai'
    };
  }

  let tpl = null;
  if (/\bescalat/.test(lower) && /\bsla|breach|incident/.test(lower)) {
    tpl = INITIAL_AUTOMATION_TEMPLATES.find((t) => t.templateId === 'escalate_unresolved_breached_incident');
  } else if (/\bcritical\b/.test(lower) && /\bsla|approach/.test(lower)) {
    tpl = INITIAL_AUTOMATION_TEMPLATES.find((t) => t.templateId === 'critical_incident_sla_manager_notify');
  } else if (/\brecur|repeat/.test(lower) && /\bincident/.test(lower)) {
    tpl = INITIAL_AUTOMATION_TEMPLATES.find((t) => t.templateId === 'recurring_incidents_area_manager_notify');
  } else if (/\boverdue\b/.test(lower) && /\btask/.test(lower)) {
    tpl = INITIAL_AUTOMATION_TEMPLATES.find((t) => t.templateId === 'overdue_tasks_manager_notify');
  } else if (/\b(upcoming|due\s+soon|deadline)\b/.test(lower) && /\btask/.test(lower)) {
    tpl = INITIAL_AUTOMATION_TEMPLATES.find((t) => t.templateId === 'upcoming_task_deadlines_employee_notify');
  } else if (/\b(summary|report|digest)\b/.test(lower) && /\b(daily|weekly|every|schedule|scheduled)\b/.test(lower)) {
    tpl = INITIAL_AUTOMATION_TEMPLATES.find((t) => t.templateId === 'scheduled_operational_summary');
  }

  if (!tpl) return null;

  const timeMatch = lower.match(/\bat\s+(\d{1,2}):(\d{2})\b/);
  const triggerConfig = { ...tpl.triggerConfig };
  if (tpl.triggerType === 'scheduled' && timeMatch) {
    triggerConfig.dailyAt = `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;
  }

  return {
    name: department ? `${tpl.name} (${department})` : tpl.name,
    description: tpl.description,
    triggerType: tpl.triggerType,
    triggerConfig,
    conditions: { ...(tpl.conditions || {}), ...(department ? { department } : {}) },
    actions: tpl.actions.map((a) => ({ ...a, config: { ...(a.config || {}) } })),
    timezone: args.timezone || 'Asia/Kolkata',
    approvalLevel: tpl.approvalLevel,
    dedupeWindowMinutes: tpl.dedupeWindowMinutes,
    scope,
    department,
    source: 'ai'
  };
}

function describeRuleComponents(rule) {
  const trig =
    rule.triggerType === 'scheduled'
      ? `Scheduled (${JSON.stringify(rule.triggerConfig)} in ${rule.timezone})`
      : rule.triggerType === 'event'
        ? `Event (${rule.triggerConfig?.eventType})`
        : `Threshold (${rule.triggerConfig?.metric})`;
  const condStr =
    Object.keys(rule.conditions || {}).length > 0
      ? Object.entries(rule.conditions).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('/') : v}`).join(', ')
      : 'All in authorized scope';
  const actStr = (rule.actions || []).map((a) => a.type).join(', ');
  const recStr = (rule.actions || []).some((a) => a.type === 'notify_managers')
    ? 'Responsible managers in scope'
    : (rule.actions || []).some((a) => a.type === 'notify_assignees')
      ? 'Assigned task employees'
      : (rule.actions || []).some((a) => a.type === 'generate_operational_summary')
        ? 'Rule owner / authorized managers'
        : 'Configured escalation/notification targets';
  return { trig, condStr, actStr, recStr };
}

function registerAutomationTools(registry) {
  registry.registerTool({
    name: 'create_automation_rule',
    module: 'automations',
    label: 'Create Persistent Automation Rule',
    description: 'Propose and create a validated, RBAC-scoped automation rule (requires explicit user confirmation before persisting).',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        triggerType: { type: 'string', enum: ['scheduled', 'event', 'threshold'] },
        triggerConfig: {
          type: 'object',
          properties: {
            cron: { type: 'string' },
            eventType: { type: 'string' },
            metric: { type: 'string' }
          }
        },
        conditions: {
          type: 'object',
          properties: {
            department: { type: 'string' },
            severity: { type: 'string' }
          }
        },
        actions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              target: { type: 'string' }
            }
          }
        },
        timezone: { type: 'string' },
        scope: { type: 'string', enum: ['organization', 'department', 'team'] },
        department: { type: 'string' },
        approvalLevel: { type: 'string', enum: ['auto', 'manager_approval', 'admin_approval'] }
      }
    },
    async prepare({ promptText, args, data, user, ClarificationError }) {
      const draft = draftRuleFromPrompt(promptText, args, data, user);
      if (!draft) {
        throw new ClarificationError(
          'Could you specify the trigger and action for this automation? For example: "Notify managers whenever a critical incident is approaching its SLA" or "Generate a daily operational summary at 09:00".',
          { toolName: 'create_automation_rule', missingFields: ['triggerType', 'actions'] }
        );
      }
      // Run full RBAC + schema validation BEFORE showing confirmation card
      await automationService._validateAndNormalizeRule(draft, user, null);
      const { trig, condStr, actStr, recStr } = describeRuleComponents(draft);

      return {
        actionLabel: 'Save Automation Rule',
        summary:
          `Create automation **"${draft.name}"** (` +
          `Trigger: \`${trig}\` · Conditions: \`${condStr}\` · Recipients: ${recStr} · Actions: \`${actStr}\` · Approval: \`${draft.approvalLevel}\`).`,
        reasoning: 'Validated trigger, conditions, scope, and registered action handlers.',
        warnings:
          draft.approvalLevel !== 'auto'
            ? [`High-impact actions require "${draft.approvalLevel}" before executing.`]
            : ['Rule will execute in background subject to live RBAC and automation kill-switch checks.'],
        args: draft
      };
    },
    async execute({ args, user }) {
      const saved = await automationService.createRule({ ...args, source: 'ai' }, user);
      const { trig, condStr, actStr, recStr } = describeRuleComponents(saved);
      return {
        recordType: 'automation_rule',
        recordId: String(saved.id),
        route: '/alerts',
        message:
          `Automation rule **#${saved.id} "${saved.name}"** saved and ${saved.enabled ? 'enabled' : 'disabled'}.\n` +
          `- **Trigger**: ${trig}\n` +
          `- **Conditions**: ${condStr}\n` +
          `- **Recipients**: ${recStr}\n` +
          `- **Actions**: ${actStr}\n` +
          `- **Scope**: ${saved.scope}${saved.department ? ` (${saved.department})` : ''} · **Approval**: ${saved.approvalLevel}`,
        record: saved
      };
    }
  });

  registry.registerTool({
    name: 'list_automation_rules',
    module: 'automations',
    label: 'List Automation Rules',
    description: 'List persistent automation rules within authorized RBAC scope.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        enabledOnly: { type: 'boolean', description: 'Optional filter to return only enabled automation rules' },
        scope: { type: 'string', enum: ['organization', 'department'], description: 'Optional automation scope filter' }
      }
    },
    async prepare() {
      return { actionLabel: 'List Automation Rules', summary: 'Retrieve configured automation rules in scope.', args: {} };
    },
    async execute({ user }) {
      const rules = await automationService.listRulesForUser(user);
      const rows = rules
        .map((r) => `- **${r.name}** (\`${r.id.slice(0, 8)}\`) — ${r.triggerType} · ${r.enabled ? 'Enabled' : 'Disabled'} · Scope: ${r.scope}${r.department ? ` (${r.department})` : ''}`)
        .join('\n');
      return {
        recordType: 'automation_rules',
        route: '/alerts',
        message:
          rules.length > 0
            ? `### Configured Automation Rules (${rules.length})\n${rows}`
            : 'No automation rules are currently configured in your scope.',
        record: rules
      };
    }
  });

  registry.registerTool({
    name: 'toggle_automation_rule',
    module: 'automations',
    label: 'Enable or Disable Automation Rule',
    description: 'Toggle an existing automation rule enabled or disabled.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        ruleId: { type: 'string' },
        enabled: { type: 'boolean' }
      },
      required: ['ruleId', 'enabled']
    },
    async prepare({ promptText, args, user, memoryContext, ClarificationError }) {
      const rules = await automationService.listRulesForUser(user);
      const lower = String(promptText || '').toLowerCase();
      const targetEnabled = args.enabled !== undefined ? Boolean(args.enabled) : !/\bdisable|pause|turn\s+off|stop\b/.test(lower);
      let target =
        (args.ruleId && rules.find((r) => String(r.id) === String(args.ruleId))) ||
        rules.find((r) => lower.includes(r.name.toLowerCase()));
      let candidatesList = [];
      if (!target) {
        const recentIds = new Set((memoryContext?.lastAutomationRuleIds || []).map(String));
        const stop = new Set(['enable', 'disable', 'pause', 'resume', 'turn', 'off', 'on', 'the', 'my', 'automation', 'rule', 'please']);
        const tokens = lower
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 3 && !stop.has(w));
        if (tokens.length > 0) {
          const stateMatched = rules.filter((r) => r.enabled !== targetEnabled);
          const pool = stateMatched.length > 0 ? stateMatched : rules;
          const scored = pool
            .map((r) => {
              const hay = `${r.name} ${r.description || ''} ${r.triggerConfig?.metric || ''} ${r.department || ''}`.toLowerCase();
              const hits = tokens.filter((t) => hay.includes(t)).length;
              const memBoost = recentIds.has(String(r.id)) ? 0.5 : 0;
              return { rule: r, hits, score: hits + memBoost };
            })
            .filter((s) => s.hits > 0)
            .sort((a, b) => b.score - a.score);
          if (scored.length === 1 || (scored.length > 1 && scored[0].score > scored[1].score)) {
            target = scored[0].rule;
          } else if (scored.length > 1) {
            candidatesList = scored.filter((s) => s.score === scored[0].score).map((s) => s.rule);
          }
        }
      }
      if (!target) {
        const msg =
          candidatesList.length > 1
            ? `Multiple automation rules match ("${candidatesList.map((c) => `${c.name} [${c.id.slice(0, 8)}]`).join('", "')}"). Which one should I ${targetEnabled ? 'enable' : 'disable'}?`
            : 'Which automation rule should be enabled or disabled?';
        throw new ClarificationError(msg, {
          toolName: 'toggle_automation_rule',
          missingFields: ['ruleId']
        });
      }
      const enabled = targetEnabled;
      return {
        actionLabel: enabled ? 'Enable Automation Rule' : 'Disable Automation Rule',
        summary: `${enabled ? 'Enable' : 'Disable'} automation rule **"${target.name}"**.`,
        args: { ruleId: String(target.id), enabled }
      };
    },
    async execute({ args, user }) {
      const updated = await automationService.toggleRule(String(args.ruleId), Boolean(args.enabled), user);
      return {
        recordType: 'automation_rule',
        recordId: String(updated.id),
        route: '/alerts',
        message: `Automation rule **"${updated.name}"** is now **${updated.enabled ? 'Enabled' : 'Disabled'}**.`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'inspect_automation_runs',
    module: 'automations',
    label: 'Inspect Automation Execution History',
    description: 'Retrieve recent automation execution runs, approval statuses, and failure diagnostics.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum number of recent automation runs to return (1-50)' },
        failureOnly: { type: 'boolean', description: 'If true, inspect only failed, timed_out, or rejected runs' },
        ruleId: { type: 'string', description: 'Optional automation rule ID filter' }
      }
    },
    async prepare({ promptText, args }) {
      const lower = String(promptText || '').toLowerCase();
      const wordNums = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
      const limitMatch = lower.match(/\blast\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/);
      const parsedLimit = limitMatch ? (Number(limitMatch[1]) || wordNums[limitMatch[1]] || 15) : Number(args?.limit) || 15;
      const failureOnly = Boolean(args?.failureOnly) || /\bfail|failed|failure|why\b/.test(lower);
      return {
        actionLabel: failureOnly ? 'Diagnose Failed Automation Run' : 'Inspect Automation Runs',
        summary: failureOnly ? 'Inspect recent failed automation execution details.' : `Fetch last ${parsedLimit} automation execution(s).`,
        args: { limit: Math.min(50, Math.max(1, parsedLimit)), failureOnly }
      };
    },
    async execute({ args, user }) {
      const allowedRules = await automationService.listRulesForUser(user);
      const allowedIds = new Set(allowedRules.map((r) => String(r.id)));
      const allRuns = (await automationStore.listRuns())
        .filter((r) => user.role === 'admin' || allowedIds.has(String(r.ruleId)));

      if (args?.failureOnly) {
        const failed = allRuns.filter((r) => ['failed', 'timed_out', 'rejected'].includes(r.status));
        if (failed.length === 0) {
          return {
            recordType: 'automation_runs',
            route: '/alerts',
            message: 'No failed, timed-out, or rejected automation executions were found in your scope.',
            record: []
          };
        }
        const latest = failed[0];
        const lastLog = Array.isArray(latest.logs) && latest.logs.length > 0 ? latest.logs[latest.logs.length - 1] : null;
        return {
          recordType: 'automation_runs',
          route: '/alerts',
          message:
            `### Latest Automation Failure Diagnosis\n` +
            `- **Rule**: **${latest.ruleName}** (\`${latest.ruleId}\`)\n` +
            `- **Run ID**: \`${latest.id}\` · **Status**: \`${latest.status}\`\n` +
            `- **Attempts**: ${latest.attemptCount}/${latest.maxAttempts} · **Started**: ${latest.startedAt}\n` +
            `- **Failure Reason**: ${latest.error || 'Rejected or aborted prior to completion.'}\n` +
            (latest.nextRetryAt ? `- **Next Retry Scheduled**: ${latest.nextRetryAt}\n` : '') +
            (lastLog ? `- **Last Execution Log**: ${lastLog}` : ''),
          record: failed.slice(0, 5)
        };
      }

      const runs = allRuns.slice(0, Number(args?.limit) || 15);
      return {
        recordType: 'automation_runs',
        route: '/alerts',
        message:
          runs.length > 0
            ? `### Recent Automation Runs (${runs.length})\n` +
              runs
                .map(
                  (r) =>
                    `- **${r.ruleName}** (\`${r.status}\`) — Attempts: ${r.attemptCount}/${r.maxAttempts} · ${r.startedAt}` +
                    (r.error ? ` — Error: ${r.error}` : '')
                )
                .join('\n')
            : 'No automation execution runs recorded yet.',
        record: runs
      };
    }
  });
}

module.exports = { registerAutomationTools, draftRuleFromPrompt };
