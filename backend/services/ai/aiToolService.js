const scopedContextService = require('./scopedContextService');
const { actionRegistry, ClarificationError } = require('./actionRegistry');
const {
  resolveDateISO,
  resolveTimeWindow,
  resolveTask
} = require('./nlEntityResolver');
const {
  registerWorkforceAndTaskTools,
  resolveAssigneeFromPromptOrArgs
} = require('./tools/workforceAndTaskTools');
const { registerWorkforceTaskExtendedTools } = require('./tools/workforceTaskExtendedTools');
const { registerMeetingAndAlertTools } = require('./tools/meetingAndAlertTools');
const { registerMeetingAlertExtendedTools } = require('./tools/meetingAlertExtendedTools');
const { registerOperationsAndPlatformTools } = require('./tools/operationsAndPlatformTools');
const { registerPlatformExtendedTools } = require('./tools/platformExtendedTools');
const { registerIncidentAndIntelligenceTools } = require('./tools/incidentAndIntelligenceTools');
const { registerAutomationTools } = require('./tools/automationTools');
const { registerSummonAndReminderTools } = require('./tools/summonAndReminderTools');

registerWorkforceAndTaskTools(actionRegistry);
registerWorkforceTaskExtendedTools(actionRegistry);
registerMeetingAndAlertTools(actionRegistry);
registerMeetingAlertExtendedTools(actionRegistry);
registerOperationsAndPlatformTools(actionRegistry);
registerPlatformExtendedTools(actionRegistry);
registerIncidentAndIntelligenceTools(actionRegistry);
registerAutomationTools(actionRegistry);
registerSummonAndReminderTools(actionRegistry);

class AIToolService {
  get registry() {
    return actionRegistry;
  }

  registerTool(definition) {
    return actionRegistry.registerTool(definition);
  }

  listAuthorizedTools(user) {
    return actionRegistry.getPublicCatalog(user);
  }

  getLLMToolSchemas(user) {
    return actionRegistry.getLLMToolSchemas(user);
  }

  /**
   * Domain & tool retrieval layer: selects the most relevant subset of authorized tools
   * (capped at `maxTools`, default 24) rather than sending all 109 schemas on every turn.
   */
  selectRelevantTools(user, queryText = '', { maxTools = 24, memoryContext = {} } = {}) {
    const allSchemas = this.getLLMToolSchemas(user);
    if (allSchemas.length <= maxTools) return allSchemas;

    const lower = String(queryText || '').toLowerCase();
    const tokens = new Set(lower.split(/[^a-z0-9_]+/).filter((w) => w.length >= 3));

    const domainKeywords = {
      tasks: ['task', 'tasks', 'overdue', 'delay', 'delayed', 'deadline', 'priority', 'subtask', 'blocked', 'blocker', 'dependency', 'dependencies', 'assign', 'reassign', 'escalate', 'workload', 'redistribute', 'remind'],
      employees: ['employee', 'employees', 'staff', 'team', 'member', 'workload', 'overloaded', 'capacity', 'bandwidth', 'department', 'inactive', 'leave', 'performance', 'onboard', 'deactivate'],
      meetings: ['meeting', 'meetings', 'schedule', 'reschedule', 'calendar', 'meet', 'agenda', 'notes', 'action', 'slot', 'availability', 'standup'],
      alerts: ['incident', 'incidents', 'alert', 'alerts', 'outage', 'critical', 'sla', 'escalate', 'announcement', 'predictive'],
      notifications: ['summon', 'call', 'office', 'notification', 'notifications', 'notify', 'reminder', 'remind', 'acknowledge'],
      analytics: ['report', 'summary', 'summarise', 'summarize', 'status', 'project', 'projects', 'analytics', 'health', 'digest', 'kpi', 'monthly', 'weekly', 'brief', 'risk', 'risks'],
      compliance: ['policy', 'policies', 'compliance', 'audit', 'acknowledge'],
      teams: ['team', 'teams', 'squad', 'progress'],
      automations: ['automation', 'automations', 'rule', 'rules', 'trigger', 'workflow', 'cron'],
      interviews: ['interview', 'interviews', 'candidate', 'feedback', 'hiring'],
      navigation: ['open', 'navigate', 'go', 'show', 'search', 'find']
    };

    const activeDomains = new Set();
    for (const [domain, words] of Object.entries(domainKeywords)) {
      if (words.some((w) => lower.includes(w))) activeDomains.add(domain);
    }

    const coreNames = new Set([
      'get_daily_attention_digest',
      'search_tasks',
      'search_employees',
      'search_meetings',
      'search_alerts',
      'get_analytics_summary',
      'generate_report',
      'compare_workloads_and_capacity',
      'get_priority_queue',
      'escalate_delayed_tasks'
    ]);

    const scored = allSchemas.map((schema) => {
      const fn = schema.function || schema;
      const toolDef = actionRegistry.getTool(fn.name);
      const mod = toolDef?.module || '';
      let score = coreNames.has(fn.name) ? 3 : 0;
      if (activeDomains.has(mod)) score += 6;

      const haystack = `${fn.name} ${fn.description || ''} ${Object.keys(fn.parameters?.properties || {}).join(' ')}`.toLowerCase();
      for (const tok of tokens) {
        if (haystack.includes(tok)) score += 2;
      }

      if (Array.isArray(memoryContext?.lastTaskIds) && memoryContext.lastTaskIds.length > 0 && mod === 'tasks') score += 3;
      if (Array.isArray(memoryContext?.lastMeetingIds) && memoryContext.lastMeetingIds.length > 0 && mod === 'meetings') score += 3;
      if (Array.isArray(memoryContext?.lastEmployeeIds) && memoryContext.lastEmployeeIds.length > 0 && (mod === 'employees' || mod === 'tasks')) score += 3;
      if (Array.isArray(memoryContext?.lastSummonIds) && memoryContext.lastSummonIds.length > 0 && mod === 'notifications') score += 4;

      return { schema, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, maxTools).map((s) => s.schema);
  }

  resolveNextWeekdayISO(text) {
    return resolveDateISO(text, { defaultOffsetDays: 3 }).date;
  }

  resolveTimeWindow(text) {
    const { startTime, endTime } = resolveTimeWindow(text);
    return { startTime, endTime };
  }

  resolveTaskFromPrompt(promptText, data, memoryContext = {}) {
    return resolveTask(promptText, data?.tasks || [], memoryContext);
  }

  resolveTeamOrEmployeeAssignee(promptText, data, memoryContext = {}) {
    return resolveAssigneeFromPromptOrArgs(promptText, {}, data, memoryContext);
  }

  async prepareActionFromPrompt(actionType, promptText, user, memoryContext = {}, args = {}, preloadedData = null) {
    const data = preloadedData || (await scopedContextService.loadScopedWorkspaceData(user));
    const step = await actionRegistry.prepareStep(actionType, {
      promptText,
      args,
      user,
      data,
      memoryContext,
      priorPreparedSteps: []
    });
    return actionRegistry.buildPendingAction([step]);
  }

  /**
   * Prepares an ordered multi-step operator plan with cross-step context passing
   * (`priorPreparedSteps`) and preserves queued downstream steps if a step requires clarification.
   */
  async prepareOperatorPlan(
    plannedSteps = [],
    user,
    memoryContext = {},
    preloadedData = null,
    { executeImmediateBeforeMutations = false } = {}
  ) {
    const data = preloadedData || (await scopedContextService.loadScopedWorkspaceData(user));
    for (const rawStep of plannedSteps) {
      actionRegistry.assertAuthorized(rawStep.toolName, user);
    }

    const immediateSteps = [];
    const immediateOutputs = [];
    const confirmableSteps = [];
    const allPrepared = [];
    const hasMixedQueryAndMutation =
      executeImmediateBeforeMutations &&
      plannedSteps.some((s) => !actionRegistry.getTool(s.toolName)?.requiresConfirmation) &&
      plannedSteps.some((s) => actionRegistry.getTool(s.toolName)?.requiresConfirmation);

    for (let idx = 0; idx < plannedSteps.length; idx += 1) {
      const rawStep = plannedSteps[idx];
      try {
        const prepared = await actionRegistry.prepareStep(rawStep.toolName, {
          promptText: rawStep.promptText || '',
          args: rawStep.args || {},
          user,
          data,
          memoryContext,
          priorPreparedSteps: allPrepared,
          priorImmediateOutputs: immediateOutputs
        });
        if (prepared.skipConfirmationProposal) {
          continue;
        }
        allPrepared.push(prepared);
        if (prepared.requiresConfirmation) {
          confirmableSteps.push(prepared);
        } else {
          immediateSteps.push(prepared);
          if (hasMixedQueryAndMutation) {
            const out = await this.executeImmediateStep(prepared, user, data, immediateOutputs);
            immediateOutputs.push(out);
          }
        }
      } catch (err) {
        if (err.isClarificationNeeded) {
          err.remainingSteps = plannedSteps.slice(idx + 1);
        }
        throw err;
      }
    }

    return {
      data,
      allPrepared,
      immediateSteps,
      immediateOutputs,
      executedImmediateCount: immediateOutputs.length,
      confirmableSteps,
      pendingAction: confirmableSteps.length > 0 ? actionRegistry.buildPendingAction(confirmableSteps) : null
    };
  }

  async executeImmediateStep(step, user, data = null, previousResults = []) {
    return actionRegistry.executeStep(step, { user, data, previousResults });
  }

  async executeConfirmedAction(pendingAction, user, overrides = {}) {
    return actionRegistry.executeConfirmedPendingAction(pendingAction, user, overrides);
  }
}

module.exports = new AIToolService();
module.exports.ClarificationError = ClarificationError;
