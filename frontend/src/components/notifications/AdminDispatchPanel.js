import React, { useState, useEffect } from 'react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { SectionCard, StatusPill } from '../OpsUI';
import { MegaphoneIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';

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

  const departments = Array.from(new Set(employees.map((e) => e.department).filter(Boolean)));

  const handleDispatch = async (e) => {
    e.preventDefault();
    setError('');
    setFeedback('');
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
      {/* Delivery & Acknowledgement Statistics */}
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="p-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-card)]">
            <p className="text-xs text-secondary">Total Tracked</p>
            <p className="text-2xl font-bold text-primary mt-1">{stats.total}</p>
          </div>
          <div className="p-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-card)]">
            <p className="text-xs text-secondary">Delivered / Seen</p>
            <p className="text-2xl font-bold text-sky-400 mt-1">
              {(stats.byStatus?.delivered || 0) + (stats.byStatus?.seen || 0)}
            </p>
          </div>
          <div className="p-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-card)]">
            <p className="text-xs text-secondary">Acknowledged</p>
            <p className="text-2xl font-bold text-emerald-400 mt-1">{stats.acknowledgedCount}</p>
          </div>
          <div className="p-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-card)]">
            <p className="text-xs text-secondary">Online Sessions</p>
            <p className="text-2xl font-bold text-amber-400 mt-1">{stats.onlineUsersCount}</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Broadcast / Targeted Notification Composer */}
        <div className="lg:col-span-6">
          <SectionCard
            title="Notification Control Panel"
            subtitle="Dispatch individual, department-wide, or organization-wide notifications"
          >
            <form onSubmit={handleDispatch} className="space-y-4">
              {error && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-400">
                  {error}
                </div>
              )}
              {feedback && (
                <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-400">
                  {feedback}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-secondary mb-1">Target Scope</label>
                  <select
                    value={targetType}
                    onChange={(e) => setTargetType(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                  >
                    {isAdmin && <option value="organization">Organization-wide</option>}
                    <option value="department">Department</option>
                    <option value="individual">Individual Employee</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-secondary mb-1">Priority</label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                  >
                    <option value="informational">Informational</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="critical">Critical (Requires Ack)</option>
                  </select>
                </div>
              </div>

              {targetType === 'department' && (
                <div>
                  <label className="block text-xs font-medium text-secondary mb-1">Department</label>
                  <select
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    required
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                  >
                    <option value="">-- Select Department --</option>
                    {departments.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {targetType === 'individual' && (
                <div>
                  <label className="block text-xs font-medium text-secondary mb-1">Recipient</label>
                  <select
                    value={targetIds[0] || ''}
                    onChange={(e) => setTargetIds(e.target.value ? [e.target.value] : [])}
                    required
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                  >
                    <option value="">-- Select Employee --</option>
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.userId}>
                        {emp.name} ({emp.department || 'General'})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-secondary mb-1">Category</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                >
                  <option value="announcement">Announcement</option>
                  <option value="alert">Urgent Alert</option>
                  <option value="reminder">Operational Reminder</option>
                  <option value="system">System Notice</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-secondary mb-1">Title</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  placeholder="e.g. Scheduled Production Maintenance Tonight"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-secondary mb-1">Message</label>
                <textarea
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  required
                  placeholder="Provide clear operational details..."
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                />
              </div>

              <button
                type="submit"
                disabled={sending}
                className="w-full py-2.5 px-4 rounded-xl bg-[#d4af37] hover:bg-[#c5a028] text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-50"
              >
                <MegaphoneIcon className="w-4 h-4" />
                {sending ? 'Dispatching...' : 'Dispatch Notification'}
              </button>
            </form>
          </SectionCard>
        </div>

        {/* Audit Trail */}
        <div className="lg:col-span-6">
          <SectionCard
            title="Notification Audit Trail"
            subtitle="Traceable record of dispatches, summons, and escalations"
          >
            <div className="space-y-2.5 max-h-[480px] overflow-y-auto pr-1">
              {auditLogs.length === 0 ? (
                <p className="text-xs text-secondary py-6 text-center">No notification audit records yet.</p>
              ) : (
                auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="p-3 rounded-xl border border-[var(--border-color)] bg-[var(--surface-subtle)] text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-primary flex items-center gap-1.5">
                        <ShieldCheckIcon className="w-4 h-4 text-[#d4af37]" />
                        {log.action}
                      </span>
                      <StatusPill tone="neutral">{log.performedByName || log.performedBy}</StatusPill>
                    </div>
                    <p className="text-secondary">
                      {log.details?.title || log.details?.message || `Target: ${log.targetId}`}
                    </p>
                    <p className="text-[11px] text-muted">
                      {new Date(log.timestamp || log.createdAt).toLocaleString()}
                    </p>
                  </div>
                ))
              )}
            </div>
          </SectionCard>
        </div>
      </div>
    </div>
  );
}
