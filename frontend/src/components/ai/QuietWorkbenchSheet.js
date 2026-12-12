import React, { useMemo } from 'react';
import {
  XMarkIcon,
  CheckCircleIcon,
  XCircleIcon,
  PlayIcon,
  ShieldExclamationIcon,
  ArrowPathIcon,
  BoltIcon
} from '@heroicons/react/24/outline';
import { CircularProgress, StatusPill } from '../OpsUI';

/**
 * Derives genuine execution plan steps solely from real SSE status updates and persisted message
 * metadata (`pendingAction.steps`, `actionResult.stepResults`) without inventing tool calls.
 */
export function deriveExecutionTrace({ sending, liveProgress, activeConversation, chatError }) {
  const messages = activeConversation?.messages || [];
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');

  if (sending && liveProgress) {
    return {
      understood: lastUser?.content || 'Processing command...',
      phase: liveProgress.phase || 'executing',
      error: null,
      steps: Array.isArray(liveProgress.steps) && liveProgress.steps.length > 0
        ? liveProgress.steps
        : [{ toolName: liveProgress.currentStep || 'analyze', label: liveProgress.label || 'Processing request', status: 'running' }]
    };
  }

  if (!lastAssistant) {
    return null;
  }

  const steps = [];
  const pending = lastAssistant.pendingAction;
  const result = lastAssistant.actionResult;

  if (result && Array.isArray(result.stepResults) && result.stepResults.length > 0) {
    for (const st of result.stepResults) {
      steps.push({
        toolName: st.toolName,
        label: st.actionLabel || st.toolName?.replace(/_/g, ' '),
        detail: st.message || st.error || st.explanation || '',
        status: st.status === 'succeeded' ? 'completed' : st.status === 'failed' ? 'failed' : 'pending'
      });
    }
  } else if (result) {
    steps.push({
      toolName: result.recordType || 'operation',
      label: result.message ? result.message.split('\n')[0].replace(/[#*`]/g, '').slice(0, 72) : 'Executed operation',
      detail: result.route ? `Module route: ${result.route}` : '',
      status: 'completed'
    });
  } else if (pending) {
    if (Array.isArray(pending.steps) && pending.steps.length > 1) {
      for (const st of pending.steps) {
        steps.push({
          toolName: st.toolName,
          label: st.actionLabel || st.toolName,
          detail: st.summary,
          status:
            pending.status === 'executed'
              ? 'completed'
              : pending.status === 'cancelled' || pending.status === 'expired'
                ? 'failed'
                : 'awaiting_confirmation'
        });
      }
    } else {
      steps.push({
        toolName: pending.toolName,
        label: pending.actionLabel,
        detail: pending.summary,
        status:
          pending.status === 'executed'
            ? 'completed'
            : pending.status === 'cancelled' || pending.status === 'expired'
              ? 'failed'
              : 'awaiting_confirmation'
      });
    }
  }

  if (steps.length === 0 && !chatError) return null;

  return {
    understood: lastUser?.content || activeConversation?.title || 'Operational command',
    phase: chatError
      ? 'failed'
      : pending?.status === 'pending'
        ? 'awaiting_confirmation'
        : 'completed',
    error: chatError || null,
    steps
  };
}

const STEP_TONE = {
  completed: { dot: 'bg-emerald-400', text: 'text-emerald-300', label: 'DONE' },
  running: { dot: 'bg-[#e8cf88] animate-pulse', text: 'text-[#e8cf88]', label: 'RUNNING' },
  awaiting_confirmation: { dot: 'bg-amber-400', text: 'text-amber-300', label: 'CONFIRM' },
  pending: { dot: 'bg-slate-600', text: 'text-muted', label: 'PENDING' },
  failed: { dot: 'bg-rose-400', text: 'text-rose-300', label: 'FAILED' }
};

const QuietWorkbenchSheet = ({
  open,
  activeTab,
  onTabChange,
  onClose,
  userRole,
  sending,
  liveProgress,
  activeConversation,
  chatError,
  canRetry,
  onRetry,
  canManageAutomations,
  automationRules,
  automationRuns,
  killSwitch,
  automationBusyId,
  automationError,
  onToggleRule,
  onRunRuleNow,
  onDecideApproval,
  onUpdateKillSwitch,
  onRefreshAutomations,
  onPromptCommand,
  overview,
  onNavigate
}) => {
  const trace = useMemo(
    () => deriveExecutionTrace({ sending, liveProgress, activeConversation, chatError }),
    [sending, liveProgress, activeConversation, chatError]
  );

  const pendingApprovals = useMemo(
    () => (automationRuns || []).filter((r) => r.status === 'awaiting_approval'),
    [automationRuns]
  );
  const failedRuns = useMemo(
    () => (automationRuns || []).filter((r) => ['failed', 'timed_out'].includes(r.status)).slice(0, 4),
    [automationRuns]
  );

  if (!open) return null;

  const tabs = [
    { id: 'plan', label: 'Live Plan' },
    ...(canManageAutomations
      ? [{ id: 'automations', label: `Automations${pendingApprovals.length ? ` (${pendingApprovals.length})` : ''}` }]
      : []),
    ...(overview ? [{ id: 'insights', label: 'Insights' }] : [])
  ];

  return (
    <aside
      aria-label="Quiet Workbench Context Sheet"
      data-testid="quiet-workbench-sheet"
      className="w-full md:w-[340px] lg:w-[360px] shrink-0 border-t md:border-t-0 md:border-l app-border inset-bg flex flex-col min-h-0 max-h-[420px] md:max-h-none"
    >
      {/* Sheet Tabs Header */}
      <div className="px-3.5 py-2.5 border-b app-border flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-3 overflow-x-auto">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onTabChange(t.id)}
              className={`text-xs pb-1 border-b-2 whitespace-nowrap transition-colors ${
                activeTab === t.id
                  ? 'border-[#e8cf88] text-[#e8cf88] font-semibold'
                  : 'border-transparent text-secondary hover:text-primary'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close context sheet"
          className="p-1 rounded-lg text-muted hover:text-primary hover-surface shrink-0"
        >
          <XMarkIcon className="w-4 h-4" />
        </button>
      </div>

      {/* Sheet Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-4">
        {activeTab === 'plan' && (
          <div className="space-y-3" data-testid="ai-execution-plan-panel">
            {!trace ? (
              <div className="py-6 text-center space-y-2">
                <p className="text-xs font-medium text-primary">No active execution plan</p>
                <p className="text-xs text-muted leading-relaxed">
                  Issue a multi-step command or workflow to inspect planned steps, tool outcomes, and recovery options here.
                </p>
              </div>
            ) : (
              <>
                <div className="border-l-2 border-[#d4af37] pl-3 py-0.5 space-y-1">
                  <span className="text-[11px] uppercase tracking-wider font-mono text-[#e8cf88]">Understood Instruction</span>
                  <p className="text-xs text-primary leading-relaxed">{trace.understood}</p>
                </div>

                <div className="rounded-xl surface-bg border app-border divide-y app-border">
                  {trace.steps.map((st, idx) => {
                    const tone = STEP_TONE[st.status] || STEP_TONE.pending;
                    return (
                      <div key={`${st.toolName}-${idx}`} className="p-3 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${tone.dot}`} />
                            <span className="text-xs font-medium text-primary truncate">
                              {idx + 1}. {st.label}
                            </span>
                          </div>
                          <span className={`text-[10px] font-mono shrink-0 ${tone.text}`}>{tone.label}</span>
                        </div>
                        {st.detail && <p className="text-[11px] text-secondary pl-4 leading-snug">{st.detail}</p>}
                      </div>
                    );
                  })}
                </div>

                {trace.error && (
                  <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 space-y-2 text-xs text-rose-300">
                    <p>{trace.error}</p>
                    {canRetry && (
                      <button
                        type="button"
                        onClick={onRetry}
                        disabled={sending}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 font-medium"
                      >
                        <ArrowPathIcon className="w-3.5 h-3.5" /> Retry Execution
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === 'automations' && canManageAutomations && (
          <div className="space-y-4" data-testid="automation-command-panel">
            {automationError && (
              <div role="alert" className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                {automationError}
              </div>
            )}

            {/* Top Action + Admin Kill Switch */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onPromptCommand('Create an automation that notifies managers about critical incidents approaching SLA.')}
                className="px-2.5 py-1.5 rounded-lg gold-soft border border-[#d4af37]/35 text-[11px] font-medium text-[#e8cf88] hover:border-[#e8cf88]/60 flex items-center gap-1"
              >
                <BoltIcon className="w-3.5 h-3.5" /> New via NL
              </button>
              <button
                type="button"
                onClick={onRefreshAutomations}
                aria-label="Refresh automations"
                className="p-1.5 rounded-lg text-secondary hover:text-primary hover-surface"
              >
                <ArrowPathIcon className="w-3.5 h-3.5" />
              </button>
            </div>

            {userRole === 'admin' && killSwitch && (
              <div className="p-3 rounded-xl surface-bg border app-border flex items-center justify-between gap-2 text-xs">
                <div>
                  <p className="font-medium text-primary">Automation Kill Switch</p>
                  <p className="text-[11px] text-muted">
                    {killSwitch.automationEnabled ? 'Engine armed & active' : 'Paused by administrator'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={automationBusyId === 'kill-switch'}
                  onClick={() => onUpdateKillSwitch({ automationEnabled: !killSwitch.automationEnabled })}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono ${
                    killSwitch.automationEnabled
                      ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
                      : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                  }`}
                >
                  {killSwitch.automationEnabled ? 'ACTIVE' : 'PAUSED'}
                </button>
              </div>
            )}

            {/* Pending Approvals */}
            {pendingApprovals.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                  Pending Approvals ({pendingApprovals.length})
                </h4>
                <div className="space-y-2">
                  {pendingApprovals.map((run) => (
                    <div key={run.id} className="p-3 rounded-xl surface-bg border border-amber-500/35 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-primary truncate">{run.ruleName}</span>
                        <StatusPill label="Approval" tone="warning" dot={false} />
                      </div>
                      <p className="text-[11px] text-secondary">
                        {run.approvalRequest?.targetSummary || `${run.matchedTargets?.length || 0} matched target(s)`}
                      </p>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={automationBusyId === run.id}
                          onClick={() => onDecideApproval(run.id, 'approve')}
                          className="ops-btn-primary px-2.5 py-1 rounded-lg text-[11px] flex items-center gap-1"
                        >
                          <CheckCircleIcon className="w-3.5 h-3.5" /> Approve
                        </button>
                        <button
                          type="button"
                          disabled={automationBusyId === run.id}
                          onClick={() => onDecideApproval(run.id, 'reject')}
                          className="ops-btn-secondary px-2.5 py-1 rounded-lg text-[11px] flex items-center gap-1"
                        >
                          <XCircleIcon className="w-3.5 h-3.5" /> Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Configured Rules */}
            <div className="space-y-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-secondary">
                Configured Rules ({automationRules.length})
              </h4>
              {automationRules.length === 0 ? (
                <p className="text-xs text-muted py-2">No rules configured in your scope yet.</p>
              ) : (
                <div className="rounded-xl surface-bg border app-border divide-y app-border">
                  {automationRules.map((rule) => (
                    <div key={rule.id} className="p-3 space-y-1.5 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-medium text-primary truncate">{rule.name}</p>
                          <p className="text-[11px] text-muted">
                            {rule.triggerType} · {rule.scope}{rule.department ? ` (${rule.department})` : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={automationBusyId === rule.id}
                          onClick={() => onToggleRule(rule.id, !rule.enabled)}
                          aria-label={`${rule.enabled ? 'Disable' : 'Enable'} ${rule.name}`}
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-mono shrink-0 ${
                            rule.enabled
                              ? 'border-[#d4af37]/40 bg-[#d4af37]/12 text-[#e8cf88]'
                              : 'app-border text-muted'
                          }`}
                        >
                          {rule.enabled ? 'ON' : 'OFF'}
                        </button>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-secondary">
                        <span>Last: {rule.lastStatus || 'never run'}</span>
                        <button
                          type="button"
                          disabled={automationBusyId === rule.id || !rule.enabled}
                          onClick={() => onRunRuleNow(rule.id)}
                          className="inline-flex items-center gap-1 text-[#e8cf88] hover:underline disabled:opacity-40"
                        >
                          <PlayIcon className="w-3 h-3" /> Run
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Failed Execution Diagnostics */}
            {failedRuns.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-rose-300">
                    Recent Failures ({failedRuns.length})
                  </h4>
                  <button
                    type="button"
                    onClick={() => onPromptCommand('Why did the last automation fail?')}
                    className="text-[11px] text-[#e8cf88] hover:underline"
                  >
                    Diagnose in AI
                  </button>
                </div>
                <div className="space-y-1.5">
                  {failedRuns.map((run) => (
                    <div key={run.id} className="p-2.5 rounded-xl bg-rose-500/8 border border-rose-500/25 text-[11px] space-y-1">
                      <div className="flex items-center justify-between gap-2 text-rose-200 font-medium">
                        <span className="truncate">{run.ruleName}</span>
                        <span className="font-mono uppercase">{run.status}</span>
                      </div>
                      <p className="text-rose-300/90 leading-snug">{run.error || 'Execution aborted'}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Execution History Summary */}
            {automationRuns.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-secondary">
                  Recent Executions ({Math.min(5, automationRuns.length)})
                </h4>
                <div className="rounded-xl surface-bg border app-border divide-y app-border text-[11px]">
                  {automationRuns.slice(0, 5).map((run) => (
                    <div key={run.id} className="px-3 py-2 flex items-center justify-between gap-2">
                      <span className="text-primary truncate">{run.ruleName}</span>
                      <span className="font-mono text-secondary shrink-0">{run.status}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'insights' && overview && (
          <div className="space-y-4">
            {overview.health && (
              <div className="p-3.5 rounded-xl surface-bg border app-border space-y-3">
                <div className="flex items-center gap-3">
                  <CircularProgress value={overview.health.overall} size={64} strokeWidth={6} />
                  <div>
                    <p className="text-xs font-semibold text-primary">Workspace Health: {overview.health.overall}/100</p>
                    <p className="text-[11px] text-muted">{overview.health.healthLabel || 'Healthy'}</p>
                  </div>
                </div>
                {Array.isArray(overview.health.factors) && overview.health.factors.length > 0 && (
                  <div className="divide-y app-border border-t app-border text-xs">
                    {overview.health.factors.map((f) => (
                      <div key={f.label} className="py-2 flex items-center justify-between gap-2">
                        <span className="text-secondary truncate">{f.label}</span>
                        <span className="font-semibold text-primary tabular">{f.score}%</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="rounded-xl surface-bg border app-border overflow-hidden">
              <div className="px-3.5 py-2.5 border-b app-border flex items-center gap-2">
                <ShieldExclamationIcon className="w-4 h-4 text-[#e8cf88]" />
                <h4 className="text-xs font-semibold text-primary">AI Recommendations</h4>
              </div>
              {!overview?.recommendations?.length ? (
                <p className="px-3.5 py-4 text-xs text-muted">No active recommendations.</p>
              ) : (
                <div className="divide-y app-border">
                  {overview.recommendations.slice(0, 4).map((rec) => (
                    <div key={rec.id} className="p-3 space-y-1">
                      <p className="text-xs font-medium text-primary">{rec.title}</p>
                      <p className="text-[11px] text-secondary leading-relaxed">{rec.description}</p>
                      {rec.route && (
                        <button
                          type="button"
                          onClick={() => onNavigate(rec.route)}
                          className="text-[11px] font-medium text-[#e8cf88] hover:underline"
                        >
                          {rec.actionLabel || 'Open'} →
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};

export default QuietWorkbenchSheet;
