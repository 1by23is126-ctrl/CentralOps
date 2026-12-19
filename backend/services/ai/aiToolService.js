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
