import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import {
  CheckCircleIcon,
  XCircleIcon,
  ArrowTopRightOnSquareIcon,
  ExclamationTriangleIcon,
  ClipboardDocumentIcon,
  CheckIcon,
  ChevronDownIcon,
  SparklesIcon,
  ArrowPathIcon,
  ShieldCheckIcon
} from '@heroicons/react/24/outline';
import { messageVariants } from '../lib/motion';

const extractTelemetryItems = (actionResult) => {
  const rec = actionResult?.record || actionResult?.data || actionResult;
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return [];
  const items = [];
  if (rec.monthOverMonth?.deltas || rec.deltas) {
    const mom = rec.monthOverMonth || rec;
    if (mom.currentPeriod?.completedTasks !== undefined) {
      items.push({ label: 'Completed (Curr)', value: mom.currentPeriod.completedTasks, tone: 'gold' });
    }
    if (mom.deltas?.completionRateDeltaPct !== undefined) {
      const sign = mom.deltas.completionRateDeltaPct >= 0 ? '+' : '';
      items.push({ label: 'Completion Δ', value: `${sign}${mom.deltas.completionRateDeltaPct}%`, tone: mom.deltas.completionRateDeltaPct >= 0 ? 'emerald' : 'amber' });
    }
    if (mom.currentPeriod?.incidentsCreated !== undefined) {
      items.push({ label: 'Incidents (Curr)', value: mom.currentPeriod.incidentsCreated, tone: 'neutral' });
    }
    if (mom.deltas?.incidentDelta !== undefined) {
      const sign = mom.deltas.incidentDelta > 0 ? '+' : '';
      items.push({ label: 'Incident Δ', value: `${sign}${mom.deltas.incidentDelta}`, tone: mom.deltas.incidentDelta > 0 ? 'rose' : 'emerald' });
    }
  }
  if (rec.slaSummary || typeof rec.breachedCount === 'number' || typeof rec.approachingBreachCount === 'number') {
    const sla = rec.slaSummary || rec;
    if (typeof sla.breachedCount === 'number') {
      items.push({ label: 'SLA Breached', value: sla.breachedCount, tone: sla.breachedCount > 0 ? 'rose' : 'emerald' });
    }
    if (typeof sla.approachingBreachCount === 'number') {
      items.push({ label: 'Approaching SLA', value: sla.approachingBreachCount, tone: sla.approachingBreachCount > 0 ? 'amber' : 'neutral' });
    }
    if (typeof sla.openCount === 'number') {
      items.push({ label: 'Active Incidents', value: sla.openCount, tone: 'gold' });
    }
  }
  if (rec.totals && typeof rec.totals === 'object') {
    if (typeof rec.totals.totalTasks === 'number') {
      items.push({ label: 'Total Tasks', value: rec.totals.totalTasks, tone: 'neutral' });
    }
    if (typeof rec.totals.overdueTasks === 'number') {
      items.push({ label: 'Overdue Tasks', value: rec.totals.overdueTasks, tone: rec.totals.overdueTasks > 0 ? 'amber' : 'emerald' });
    }
    if (typeof rec.totals.completionRatePct === 'number') {
      items.push({ label: 'Completion Rate', value: `${rec.totals.completionRatePct}%`, tone: 'gold' });
    }
  }
  if (Array.isArray(rec.risks) && items.length < 4) {
    const highRisks = rec.risks.filter((r) => ['critical', 'high'].includes(String(r.severity || '').toLowerCase())).length;
    items.push({ label: 'Operational Risks', value: rec.risks.length, tone: highRisks > 0 ? 'amber' : 'neutral' });
  }
  return items.slice(0, 4);
};

const TelemetryStrip = ({ actionResult }) => {
  const items = extractTelemetryItems(actionResult);
  if (items.length === 0) return null;
  const toneClass = {
    gold: 'text-[#e8cf88]',
    emerald: 'text-emerald-300',
    amber: 'text-amber-300',
    rose: 'text-rose-300',
    neutral: 'text-primary'
  };
  return (
    <div
      data-testid="ai-telemetry-strip"
      className="grid grid-cols-2 sm:grid-cols-4 gap-px rounded-xl overflow-hidden border app-border bg-white/5"
    >
      {items.map((item) => (
        <div key={item.label} className="surface-bg px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-[0.14em] text-muted">{item.label}</p>
          <p className={`kpi-number text-lg font-semibold mt-0.5 tabular-nums ${toneClass[item.tone] || 'text-primary'}`}>
            {item.value}
          </p>
        </div>
      ))}
    </div>
  );
};

const ApprovalCard = ({ pending, conversationId, actionBusyId, onConfirmAction, compact = false }) => {
  if (!pending) return null;
  const affectedCount = pending.affectedCount ?? pending.payload?.affectedCount;
  const targetLabel =
    pending.affectedSummary ||
    pending.payload?.assigneeName ||
    pending.payload?.employeeName ||
    pending.payload?.department ||
    (Array.isArray(pending.payload?.participants) && pending.payload.participants.length > 0
      ? `${pending.payload.participants.length} participant(s)`
      : null);
  const permissionNote =
    pending.requiredPermission ||
    pending.permissionScope ||
    (pending.riskLevel === 'destructive'
      ? 'Elevated RBAC & explicit confirmation required'
      : 'RBAC-verified mutation with audit log');

  return (
    <div
      data-testid={compact ? undefined : 'ai-pending-action-card'}
      className={`${compact ? 'p-3 rounded-lg space-y-2' : 'p-4 rounded-xl space-y-3'} surface-bg border ${
        pending.riskLevel === 'destructive' ? 'border-rose-500/45' : 'border-[#d4af37]/35'
      }`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 min-w-0">
          <ShieldCheckIcon className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} text-[#e8cf88] flex-shrink-0`} />
          <span className={`${compact ? 'text-[11px]' : 'text-xs'} font-semibold uppercase tracking-wider text-[#e8cf88]`}>
            {pending.actionLabel}
          </span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {pending.riskLevel === 'destructive' && (
            <span className="text-[10px] px-2 py-0.5 rounded border border-rose-500/40 bg-rose-500/10 uppercase text-rose-300 font-semibold">
              Destructive
            </span>
          )}
          {(pending.isBulk || (typeof affectedCount === 'number' && affectedCount > 1)) && (
            <span className="text-[10px] px-2 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 uppercase text-amber-200 font-semibold">
              Bulk{typeof affectedCount === 'number' ? ` · ${affectedCount}` : ''}
            </span>
          )}
          <span className={`${compact ? 'text-[10px]' : 'text-[11px]'} px-2 py-0.5 rounded border app-border uppercase text-secondary`}>
            {pending.status}
          </span>
        </div>
      </div>

      {pending.isMultiStep && Array.isArray(pending.steps) && pending.steps.length > 1 ? (
        <ol className={`space-y-1.5 ${compact ? 'text-xs' : 'text-sm'} text-primary list-decimal list-inside`}>
          {pending.steps.map((st, sIdx) => (
            <li key={st.stepId || sIdx} className="leading-relaxed">
              <span className="font-medium">{st.actionLabel}:</span> {st.summary}
            </li>
          ))}
        </ol>
      ) : (
        <p className={`${compact ? 'text-xs' : 'text-sm'} text-primary leading-relaxed`}>{pending.summary}</p>
      )}

      {(targetLabel || permissionNote) && (
        <div className={`grid grid-cols-1 ${compact ? '' : 'sm:grid-cols-2'} gap-1.5 pt-1 border-t border-white/5 text-[11px] text-secondary`}>
          {targetLabel && (
            <div>
              <span className="text-muted uppercase tracking-wider text-[10px] mr-1">Scope:</span>
              <span className="text-primary">{targetLabel}</span>
            </div>
          )}
          <div>
            <span className="text-muted uppercase tracking-wider text-[10px] mr-1">Authority:</span>
            <span>{permissionNote}</span>
          </div>
        </div>
      )}

      {pending.warnings?.length > 0 && (
        <p className={`${compact ? 'text-[11px]' : 'text-xs'} text-amber-400 flex items-center gap-1.5`}>
          <ExclamationTriangleIcon className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} flex-shrink-0`} />
          {pending.warnings.join(' ')}
        </p>
      )}

      {pending.status === 'pending' && onConfirmAction && (
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            disabled={actionBusyId === pending.confirmationId}
            onClick={() => onConfirmAction(conversationId, pending.confirmationId, 'confirm')}
            className={`ops-btn-primary ${compact ? 'px-3 py-1.5 text-[11px]' : 'px-3.5 py-1.5 text-xs'} rounded-lg flex items-center gap-1.5`}
          >
            <CheckCircleIcon className={compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
            {actionBusyId === pending.confirmationId ? 'Executing...' : 'Confirm & Execute'}
          </button>
          <button
            type="button"
            disabled={actionBusyId === pending.confirmationId}
            onClick={() => onConfirmAction(conversationId, pending.confirmationId, 'cancel')}
            className={`ops-btn-secondary ${compact ? 'px-3 py-1.5 text-[11px]' : 'px-3.5 py-1.5 text-xs'} rounded-lg flex items-center gap-1.5`}
          >
            <XCircleIcon className={compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
            Cancel
          </button>
        </div>
      )}
    </div>
  );
};

const renderInline = (text) => {
  const tokens = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g);
  return tokens.map((tok, idx) => {
    if (tok.startsWith('**') && tok.endsWith('**')) {
      return <strong key={idx} className="font-semibold text-primary">{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith('`') && tok.endsWith('`')) {
      return (
        <code key={idx} className="px-1.5 py-0.5 rounded muted-bg border app-border text-[11px] text-[#d4af37] font-mono">
          {tok.slice(1, -1)}
        </code>
      );
    }
    const linkMatch = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const [, label, href] = linkMatch;
      if (href.startsWith('/')) {
        return (
          <Link key={idx} to={href} className="text-[#d4af37] underline hover:opacity-80">
            {label}
          </Link>
        );
      }
      return (
        <a key={idx} href={href} target="_blank" rel="noopener noreferrer" className="text-[#d4af37] underline">
          {label}
        </a>
      );
    }
    return <React.Fragment key={idx}>{tok}</React.Fragment>;
  });
};

const CodeBlock = ({ lang, text, spacious = false }) => {
  const [codeCopied, setCodeCopied] = useState(false);

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard?.writeText(text);
      setCodeCopied(true);
      setTimeout(() => setCodeCopied(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <div className="rounded-xl border app-border overflow-hidden muted-bg my-2 max-w-full">
      <div className="px-3.5 py-1.5 border-b app-border inset-bg flex items-center justify-between gap-2 text-[11px] text-muted">
        <span className="uppercase tracking-wider font-mono">{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopyCode}
          className="inline-flex items-center gap-1 text-secondary hover:text-primary transition-colors"
          aria-label="Copy code block"
        >
          {codeCopied ? (
            <>
              <CheckIcon className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <ClipboardDocumentIcon className="w-3.5 h-3.5" />
              <span>Copy code</span>
            </>
          )}
        </button>
      </div>
      <pre className={`${spacious ? 'p-4 text-xs sm:text-[13px] leading-relaxed' : 'p-3 text-[11px]'} overflow-x-auto font-mono text-primary`}>
        <code>{text}</code>
      </pre>
    </div>
  );
};

export const MarkdownBlock = ({ content, spacious = false }) => {
  const lines = String(content || '').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: 'code', lang, text: codeLines.join('\n') });
      i += 1;
      continue;
    }

    // Markdown table
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|?$/.test(lines[i + 1].trim()) && lines[i + 1].includes('---')) {
      const parseRow = (rowStr) =>
        rowStr
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Headings
    if (/^#{1,3}\s+/.test(line)) {
      blocks.push({ type: 'heading', text: line.replace(/^#{1,3}\s+/, '') });
      i += 1;
      continue;
    }

    // Bullet list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'olist', items });
      continue;
    }

    if (line.trim()) {
      blocks.push({ type: 'p', text: line });
    }
    i += 1;
  }

  return (
    <div className={`${spacious ? 'space-y-3 text-sm leading-[1.7]' : 'space-y-2 text-sm leading-relaxed'} text-secondary`}>
      {blocks.map((b, idx) => {
        if (b.type === 'heading') {
          return (
            <h4 key={idx} className={`${spacious ? 'text-[15px] sm:text-base pt-2' : 'text-sm sm:text-[15px] pt-1'} font-semibold text-primary`}>
              {renderInline(b.text)}
            </h4>
          );
        }
        if (b.type === 'code') {
          return <CodeBlock key={idx} lang={b.lang} text={b.text} spacious={spacious} />;
        }
        if (b.type === 'table') {
          return (
            <div key={idx} className="overflow-x-auto rounded-lg border app-border my-1.5 max-w-full">
              <table className={`w-full text-left border-collapse ${spacious ? 'text-xs sm:text-[13px]' : 'text-[11px]'}`}>
                <thead className="muted-bg text-secondary uppercase tracking-wider">
                  <tr>
                    {b.headers.map((h, hIdx) => (
                      <th key={hIdx} className={`${spacious ? 'px-3.5 py-2.5' : 'px-2.5 py-2'} border-b app-border font-semibold whitespace-nowrap`}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y app-border">
                  {b.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-[color:var(--bg-muted)]/60">
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className={`${spacious ? 'px-3.5 py-2' : 'px-2.5 py-1.5'} text-primary whitespace-nowrap`}>
                          {renderInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (b.type === 'list') {
          return (
            <ul key={idx} className="space-y-1 pl-4 list-disc marker:text-[#d4af37]">
              {b.items.map((item, iIdx) => (
                <li key={iIdx}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        if (b.type === 'olist') {
          return (
            <ol key={idx} className="space-y-1 pl-5 list-decimal marker:text-[#d4af37]">
              {b.items.map((item, iIdx) => (
                <li key={iIdx}>{renderInline(item)}</li>
              ))}
            </ol>
          );
        }
        return <p key={idx}>{renderInline(b.text)}</p>;
      })}
    </div>
  );
};

export const AIMessageRenderer = ({
  message,
  conversationId,
  onFollowUp,
  onConfirmAction,
  actionBusyId,
  onNavigate,
  onRegenerate,
  isRegenerating = false,
  spacious = false
}) => {
  const isUser = message.role === 'user';
  const pending = message.pendingAction;
  const [copied, setCopied] = useState(false);
  const [insightsOpen, setInsightsOpen] = useState(false);

  const handleCopy = async () => {
    if (!message.content) return;
    try {
      await navigator.clipboard?.writeText(message.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const formattedTime = message.createdAt
    ? new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  if (spacious) {
    return (
      <motion.div
        variants={messageVariants}
        initial="initial"
        animate="animate"
        className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
      >
        {isUser ? (
          <div className="max-w-[85%] sm:max-w-[74%] rounded-2xl rounded-tr-sm px-4 py-3 bg-[#d4af37]/14 border border-[#d4af37]/30 text-primary shadow-sm">
            <p className="whitespace-pre-wrap text-sm sm:text-[15px] leading-relaxed text-primary">
              {message.content}
            </p>
            {formattedTime && (
              <p className="text-[11px] text-secondary/75 mt-1.5 text-right">{formattedTime}</p>
            )}
          </div>
        ) : (
          <div className="w-full flex items-start gap-3.5 group">
            <div className="hidden sm:flex w-7 h-7 rounded-lg bg-[#d4af37]/10 border border-[#d4af37]/25 items-center justify-center flex-shrink-0 mt-1">
              <SparklesIcon className="w-3.5 h-3.5 text-[#e8cf88]" />
            </div>
            <div className="flex-1 min-w-0 border-l-2 border-[#d4af37]/50 pl-4 sm:pl-5 py-1 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold tracking-tight text-primary">CentralOps AI</span>
                  {message.provider && (
                    <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full surface-bg border app-border text-secondary truncate">
                      {message.provider}
                    </span>
                  )}
                </div>
                {formattedTime && <span className="text-[11px] text-muted flex-shrink-0">{formattedTime}</span>}
              </div>

              {message.providerWarning && (
                <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-xs text-amber-300 flex items-center gap-2">
                  <ExclamationTriangleIcon className="w-4 h-4 flex-shrink-0" />
                  <span>{message.providerWarning}</span>
                </div>
              )}

              <MarkdownBlock content={message.content} spacious />

              <TelemetryStrip actionResult={message.actionResult} />

              {message.chart && Array.isArray(message.chart.data) && message.chart.data.length > 0 && (
                <div className="p-4 rounded-xl surface-bg border app-border">
                  <p className="text-xs font-semibold text-primary mb-2.5">{message.chart.title}</p>
                  <div className="h-48 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={message.chart.data}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-stroke)" />
                        <XAxis dataKey={message.chart.xKey} tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} />
                        <YAxis tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} allowDecimals={false} />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: 'var(--tooltip-bg)',
                            borderColor: 'var(--border-strong)',
                            borderRadius: '10px',
                            fontSize: '12px',
                            color: 'var(--text-primary)'
                          }}
                        />
                        <Bar dataKey={message.chart.yKey} fill="var(--chart-gold)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              <ApprovalCard
                pending={pending}
                conversationId={conversationId}
                actionBusyId={actionBusyId}
                onConfirmAction={onConfirmAction}
              />

              {Array.isArray(message.links) && message.links.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-2 border-t app-border">
                  {message.links.map((lnk, idx) => (
                    <Link
                      key={`${lnk.path}-${idx}`}
                      to={lnk.path}
                      onClick={onNavigate}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs surface-bg border app-border text-[#e8cf88] hover:border-[#d4af37]/50 transition-colors"
                    >
                      <span>{lnk.label}</span>
                      <ArrowTopRightOnSquareIcon className="w-3.5 h-3.5" />
                    </Link>
                  ))}
                </div>
              )}

              {Array.isArray(message.suggestedFollowUps) && message.suggestedFollowUps.length > 0 && onFollowUp && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {message.suggestedFollowUps.slice(0, 3).map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => onFollowUp(q)}
                      className="text-xs px-3 py-1.5 rounded-full surface-bg border app-border text-secondary hover:text-primary hover:border-[#d4af37]/45 transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-2 border-t app-border text-xs text-muted">
                <div className="flex items-center gap-3 flex-wrap">
                  {Array.isArray(message.citations) && message.citations.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setInsightsOpen((p) => !p)}
                      className="inline-flex items-center gap-1 text-[#e8cf88] hover:underline"
                    >
                      <span>Grounded Sources ({message.citations.length})</span>
                      <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${insightsOpen ? 'rotate-180' : ''}`} />
                    </button>
                  )}
                  {message.model && <span className="text-[11px] text-muted">{message.model}</span>}
                </div>

                <div className="flex items-center gap-3">
                  {onRegenerate && (
                    <button
                      type="button"
                      onClick={onRegenerate}
                      disabled={isRegenerating}
                      className="inline-flex items-center gap-1 text-secondary hover:text-primary disabled:opacity-50 transition-colors"
                      aria-label="Regenerate response"
                    >
                      <ArrowPathIcon className={`w-3.5 h-3.5 ${isRegenerating ? 'animate-spin' : ''}`} />
                      <span>Regenerate</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1 text-secondary hover:text-primary transition-colors"
                    aria-label="Copy AI response"
                  >
                    {copied ? (
                      <>
                        <CheckIcon className="w-3.5 h-3.5 text-emerald-400" />
                        <span className="text-emerald-400">Copied</span>
                      </>
                    ) : (
                      <>
                        <ClipboardDocumentIcon className="w-3.5 h-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <AnimatePresence>
                {insightsOpen && Array.isArray(message.citations) && message.citations.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="overflow-hidden space-y-1.5 pt-1"
                  >
                    {message.citations.map((c, idx) => (
                      <div key={idx} className="px-3 py-2 rounded-lg surface-bg border app-border text-xs flex items-center justify-between gap-2">
                        <span className="text-primary truncate">{c.title}</span>
                        <span className="text-secondary truncate">{c.detail}</span>
                      </div>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        )}
      </motion.div>
    );
  }

  return (
    <motion.div
      variants={messageVariants}
      initial="initial"
      animate="animate"
      className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
    >
      <div
        className={`rounded-xl text-sm ${
          isUser
            ? `${spacious ? 'max-w-[82%] px-4 py-3' : 'max-w-[92%] px-4 py-3'} bg-[#d4af37]/15 border border-[#d4af37]/30 text-primary`
            : `${spacious ? 'w-full max-w-full px-5 py-4' : 'max-w-[92%] px-4 py-3 w-full'} muted-bg border app-border text-secondary`
        }`}
      >
        {isUser ? (
          <div>
            <p className="whitespace-pre-wrap text-primary">{message.content}</p>
            {formattedTime && (
              <p className="text-[10px] text-muted mt-1 text-right">{formattedTime}</p>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {message.providerWarning && (
              <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-300 flex items-center gap-1.5">
                <ExclamationTriangleIcon className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{message.providerWarning}</span>
              </div>
            )}
            <MarkdownBlock content={message.content} spacious={spacious} />

            {/* Embedded Recharts Visualization */}
            {message.chart && Array.isArray(message.chart.data) && message.chart.data.length > 0 && (
              <div className="p-3 rounded-lg surface-bg border app-border">
                <p className="text-[11px] font-semibold text-primary mb-2">{message.chart.title}</p>
                <div className="h-40 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={message.chart.data}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-stroke)" />
                      <XAxis dataKey={message.chart.xKey} tick={{ fontSize: 10, fill: 'var(--text-secondary)' }} />
                      <YAxis tick={{ fontSize: 10, fill: 'var(--text-secondary)' }} allowDecimals={false} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: 'var(--tooltip-bg)',
                          borderColor: 'var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '11px',
                          color: 'var(--text-primary)'
                        }}
                      />
                      <Bar dataKey={message.chart.yKey} fill="var(--chart-gold)" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            {/* Pending Action Confirmation Card */}
            <ApprovalCard
              pending={pending}
              conversationId={conversationId}
              actionBusyId={actionBusyId}
              onConfirmAction={onConfirmAction}
              compact
            />

            {/* Module & Record Links */}
            {Array.isArray(message.links) && message.links.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1 border-t app-border">
                {message.links.map((lnk, idx) => (
                  <Link
                    key={`${lnk.path}-${idx}`}
                    to={lnk.path}
                    onClick={onNavigate}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] surface-bg border app-border text-[#d4af37] hover:border-[#d4af37]/50"
                  >
                    <span>{lnk.label}</span>
                    <ArrowTopRightOnSquareIcon className="w-3 h-3" />
                  </Link>
                ))}
              </div>
            )}

            {/* Suggested Follow-Ups */}
            {Array.isArray(message.suggestedFollowUps) && message.suggestedFollowUps.length > 0 && onFollowUp && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {message.suggestedFollowUps.slice(0, 3).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => onFollowUp(q)}
                    className="text-[11px] px-2.5 py-1 rounded-full surface-bg border app-border text-secondary hover:text-primary hover:border-[#d4af37]/40 transition-colors"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1.5 border-t app-border text-[10px] text-muted">
              <div className="flex items-center gap-3">
                {message.provider && (
                  <span>
                    {message.provider} · {message.model}
                  </span>
                )}
                {formattedTime && <span>{formattedTime}</span>}
                {Array.isArray(message.citations) && message.citations.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setInsightsOpen((p) => !p)}
                    className="inline-flex items-center gap-1 text-[#e8cf88] hover:underline"
                  >
                    <span>Grounded Sources ({message.citations.length})</span>
                    <ChevronDownIcon className={`w-3 h-3 transition-transform ${insightsOpen ? 'rotate-180' : ''}`} />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 text-secondary hover:text-primary"
                aria-label="Copy AI response"
              >
                {copied ? (
                  <>
                    <CheckIcon className="w-3 h-3 text-emerald-400" />
                    <span className="text-emerald-400">Copied</span>
                  </>
                ) : (
                  <>
                    <ClipboardDocumentIcon className="w-3 h-3" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>

            <AnimatePresence>
              {insightsOpen && Array.isArray(message.citations) && message.citations.length > 0 && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  className="overflow-hidden space-y-1.5 pt-1"
                >
                  {message.citations.map((c, idx) => (
                    <div key={idx} className="px-2.5 py-1.5 rounded-lg surface-bg border app-border text-[11px] flex items-center justify-between gap-2">
                      <span className="text-primary truncate">{c.title}</span>
                      <span className="text-muted truncate">{c.detail}</span>
                    </div>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>
    </motion.div>
  );
};
