import React, { useState, useEffect, useMemo } from 'react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { SectionCard } from '../OpsUI';
import { GlassSelect } from '../ui/LiquidGlass';
import { Megaphone, ShieldCheck, Clock } from 'lucide-react';

const PRIORITY_OPTIONS = [
  { value: 'informational', label: 'Informational' },
  { value: 'normal', label: 'Normal' },
  { value: 'high', label: 'High Priority' },
  { value: 'critical', label: 'Critical (Requires Ack)' }
];

const CATEGORY_OPTIONS = [
  { value: 'announcement', label: 'Announcement' },
  { value: 'alert', label: 'Urgent Alert' },
  { value: 'reminder', label: 'Operational Reminder' },
  { value: 'system', label: 'System Notice' }
];

export default function AdminDispatchPanel() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [targetType, setTargetType] = useState(isAdmin ? 'organization' : 'department');
  const [department, setDepartment] = useState('');
  const [targetIds, setTargetIds] = useState([]);
  const [category, setCategory] = useState('announcement');
  const [priority, setPriority] = useState('normal');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [employees, setEmployees] = useState([]);
  const [stats, setStats] = useState(null);
  const [auditLogs, setAuditLogs] = useState([]);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const loadPanelData = async () => {
    try {
      const [empRes, statsRes, auditRes] = await Promise.all([
        api.get('/employees').catch(() => null),
        api.get('/notifications/stats').catch(() => null),
        api.get('/notifications/audit').catch(() => null)
      ]);
      if (empRes?.data?.data?.employees) setEmployees(empRes.data.data.employees);
      if (statsRes?.data?.data?.stats) setStats(statsRes.data.data.stats);
      if (auditRes?.data?.data?.logs) setAuditLogs(auditRes.data.data.logs);
    } catch (_) {}
  };

  useEffect(() => {
    loadPanelData();
  }, []);

  const departments = useMemo(
    () => Array.from(new Set(employees.map((e) => e.department).filter(Boolean))),
    [employees]
  );

  const scopeOptions = useMemo(
    () => [
      ...(isAdmin ? [{ value: 'organization', label: 'Organization-wide' }] : []),
      { value: 'department', label: 'Department' },
      { value: 'individual', label: 'Individual Employee' }
    ],
    [isAdmin]
  );

  const departmentOptions = useMemo(
    () => departments.map((d) => ({ value: d, label: d })),
    [departments]
  );

  const employeeOptions = useMemo(
    () =>
      employees.map((emp) => ({
        value: String(emp.userId),
        label: `${emp.name} · ${emp.department || 'General'}`
      })),
    [employees]
  );

  const handleDispatch = async (e) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    if (targetType === 'department' && !department) {
      setError('Please select a target department.');
      return;
    }
    if (targetType === 'individual' && !targetIds[0]) {
      setError('Please select a recipient employee.');
      return;
    }
    setSending(true);
    try {
      const res = await api.post('/notifications/send', {
        targetType,
        department: targetType === 'department' ? department : undefined,
        targetIds: targetType === 'individual' ? targetIds : undefined,
        category,
        priority,
        title,
        message
      });
      setFeedback(`Dispatched to ${res.data?.data?.sentCount || 0} recipient(s).`);
      setTitle('');
      setMessage('');
      loadPanelData();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to dispatch notification.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Monochromatic Enterprise Delivery Telemetry */}
      {stats && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {[
            { label: 'Total Tracked', value: stats.total, sub: 'Persistent history' },
            {
              label: 'Delivered / Seen',
              value: (stats.byStatus?.delivered || 0) + (stats.byStatus?.seen || 0),
              sub: 'Active session receipts'
            },
            { label: 'Acknowledged', value: stats.acknowledgedCount, sub: 'Confirmed actions' },
            { label: 'Online Sessions', value: stats.onlineUsersCount, sub: 'Connected sockets' }
          ].map((m) => (
            <div
              key={m.label}
              className="luxury-card rounded-xl p-4 flex flex-col justify-between"
            >
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                {m.label}
              </p>
              <p className="text-2xl font-semibold text-primary kpi-number mt-2">{m.value}</p>
              <p className="text-[11px] text-secondary mt-1">{m.sub}</p>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Broadcast / Targeted Notification Composer */}
        <div className="lg:col-span-6 flex flex-col">
          <SectionCard
            title="Notification Control Panel"
            subtitle="Dispatch individual, department-wide, or organization-wide announcements"
            className="!overflow-visible flex-1"
          >
            <form onSubmit={handleDispatch} className="p-5 space-y-4">
              {error && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300">
                  {error}
                </div>
              )}
              {feedback && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-300">
                  {feedback}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                    Target Scope
                  </label>
                  <GlassSelect
                    testId="dispatch-scope-select"
                    ariaLabel="Target scope"
                    value={targetType}
                    onChange={setTargetType}
                    options={scopeOptions}
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                    Priority
                  </label>
                  <GlassSelect
                    testId="dispatch-priority-select"
                    ariaLabel="Notification priority"
                    value={priority}
                    onChange={setPriority}
                    options={PRIORITY_OPTIONS}
                  />
                </div>
              </div>

              {targetType === 'department' && (
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                    Department
                  </label>
                  <GlassSelect
                    testId="dispatch-department-select"
                    ariaLabel="Target department"
                    placeholder="Select Department"
                    value={department}
                    onChange={setDepartment}
                    options={departmentOptions}
                  />
                </div>
              )}

              {targetType === 'individual' && (
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                    Recipient
                  </label>
                  <GlassSelect
                    testId="dispatch-recipient-select"
                    ariaLabel="Target recipient"
                    placeholder="Select Employee"
                    value={targetIds[0] || ''}
                    onChange={(val) => setTargetIds(val ? [val] : [])}
                    options={employeeOptions}
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                  Category
                </label>
                <GlassSelect
                  testId="dispatch-category-select"
                  ariaLabel="Notification category"
                  value={category}
                  onChange={setCategory}
                  options={CATEGORY_OPTIONS}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                  Title
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  placeholder="e.g. Scheduled Production Maintenance Tonight"
                  className="w-full px-3.5 py-2 ops-input !rounded-xl text-xs sm:text-[13px]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                  Message
                </label>
                <textarea
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  required
                  placeholder="Provide clear operational details..."
                  className="w-full px-3.5 py-2.5 ops-input !rounded-xl text-xs sm:text-[13px] leading-relaxed"
                />
              </div>

              <button
                type="submit"
                disabled={sending}
                data-testid="dispatch-submit-btn"
                className="w-full py-2.5 px-4 rounded-full ops-btn-primary text-xs sm:text-[13px] flex items-center justify-center gap-2"
              >
                <Megaphone className="w-3.5 h-3.5" strokeWidth={1.9} />
                <span>{sending ? 'Dispatching...' : 'Dispatch Notification'}</span>
              </button>
            </form>
          </SectionCard>
        </div>

        {/* Audit Trail */}
        <div className="lg:col-span-6 flex flex-col">
          <SectionCard
            title="Notification Audit Trail"
            subtitle="Traceable record of dispatches, summons, and escalations"
            className="flex-1"
          >
            {auditLogs.length === 0 ? (
              <div className="py-16 px-6 text-center">
                <div className="w-10 h-10 rounded-full glass-icon-btn mx-auto mb-3">
                  <ShieldCheck className="w-4 h-4 text-[color:var(--gold-champagne)]" strokeWidth={1.75} />
                </div>
                <p className="text-sm font-semibold text-primary">No audit records yet</p>
                <p className="text-xs text-secondary mt-1 max-w-sm mx-auto leading-relaxed">
                  Administrative dispatches, summons, and escalation events will be logged here automatically.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[color:var(--glass-border-subtle)] max-h-[520px] overflow-y-auto">
                {auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="px-5 py-3.5 text-xs space-y-1.5 hover:bg-[color:var(--glass-pill-hover)] transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-primary inline-flex items-center gap-2">
                        <ShieldCheck className="w-3.5 h-3.5 text-[color:var(--gold-champagne)]" strokeWidth={1.75} />
                        {log.action}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full text-[10.5px] font-medium bg-[color:var(--glass-icon-bg)] border border-[color:var(--glass-border-subtle)] text-secondary">
                        {log.performedByName || log.performedBy}
                      </span>
                    </div>
                    <p className="text-secondary leading-relaxed">
                      {log.details?.title || log.details?.message || `Target: ${log.targetId}`}
                    </p>
                    <p className="text-[11px] text-muted inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" strokeWidth={1.75} />
                      {new Date(log.timestamp || log.createdAt).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>
        </div>
      </div>
    </div>
  );
}
