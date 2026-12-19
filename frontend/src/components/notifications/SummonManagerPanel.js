import React, { useState, useEffect, useMemo } from 'react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useNotifications } from '../../context/NotificationContext';
import { SectionCard, StatusPill, EmptyState } from '../OpsUI';
import {
  BellAlertIcon,
  MagnifyingGlassIcon,
  ArrowPathIcon,
  PaperAirplaneIcon
} from '@heroicons/react/24/outline';

const STATUS_TONE = {
  sending: 'neutral',
  delivered: 'info',
  seen: 'info',
  acknowledged: 'success',
  on_my_way: 'success',
  unavailable: 'warning',
  expired: 'danger'
};

export default function SummonManagerPanel() {
  const { user } = useAuth();
  const { sentSummons, onlineUserIds, sendSummon, resendSummon } = useNotifications();
  const canManage = user?.role === 'admin' || user?.role === 'manager';

  const [employees, setEmployees] = useState([]);
  const [receivedSummons, setReceivedSummons] = useState([]);
  const [search, setSearch] = useState('');
  const [selectedUserId, setSelectedUserId] = useState('');
  const [message, setMessage] = useState('Please meet me in my office immediately.');
  const [location, setLocation] = useState('');
  const [priority, setPriority] = useState('high');
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (canManage) {
      api
        .get('/employees')
        .then((res) => setEmployees(res.data?.data?.employees || []))
        .catch(() => {});
    }
    api
      .get('/summons/received')
      .then((res) => setReceivedSummons(res.data?.data?.summons || []))
      .catch(() => {});
  }, [canManage]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees
      .filter((e) => String(e.userId) !== String(user?.id))
      .filter(
        (e) =>
          !q ||
          String(e.name || '').toLowerCase().includes(q) ||
          String(e.department || '').toLowerCase().includes(q) ||
          String(e.position || '').toLowerCase().includes(q)
      );
  }, [employees, search, user?.id]);

  const handleSend = async (e) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    if (!selectedUserId) {
      setError('Please select an employee to summon.');
      return;
    }
    setSending(true);
    try {
      const created = await sendSummon({
        recipientId: selectedUserId,
        message,
        location: location || undefined,
        priority
      });
      setFeedback(`Summon dispatched to ${created[0]?.recipientName || 'employee'}.`);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to send employee summon.');
    } finally {
      setSending(false);
    }
  };

  const handleResend = async (summonId) => {
    setError('');
    try {
      await resendSummon(summonId);
      setFeedback('Summon resent.');
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to resend summon.');
    }
  };

  return (
    <div className="space-y-6">
      {canManage && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Manual Summon Composer */}
          <div className="lg:col-span-5">
            <SectionCard title="Summon Employee" subtitle="Send an immediate high-priority attention request">
              <form onSubmit={handleSend} className="space-y-4">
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

                <div>
                  <label className="block text-xs font-medium text-secondary mb-1">Find Employee</label>
                  <div className="relative mb-2">
                    <MagnifyingGlassIcon className="w-4 h-4 text-secondary absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search by name, department, role..."
                      className="w-full pl-9 pr-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                    />
                  </div>
                  <select
                    value={selectedUserId}
                    onChange={(e) => setSelectedUserId(e.target.value)}
                    data-testid="summon-employee-select"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                  >
                    <option value="">-- Select employee --</option>
                    {filteredEmployees.map((emp) => (
                      <option key={emp.id} value={emp.userId}>
                        {emp.name} ({emp.department || 'General'}) {onlineUserIds.has(String(emp.userId)) ? '● Online' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-secondary mb-1">Message</label>
                  <textarea
                    rows={3}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    required
                    data-testid="summon-message-input"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-secondary mb-1">Location (optional)</label>
                    <input
                      type="text"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      placeholder="e.g. Conference Room A"
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-secondary mb-1">Priority</label>
                    <select
                      value={priority}
                      onChange={(e) => setPriority(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] text-sm text-primary"
                    >
                      <option value="high">High</option>
                      <option value="critical">Critical</option>
                      <option value="normal">Normal</option>
                    </select>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={sending}
                  data-testid="send-summon-btn"
                  className="w-full py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-50"
                >
                  <PaperAirplaneIcon className="w-4 h-4" />
                  {sending ? 'Sending Summon...' : 'Send Immediate Summon'}
                </button>
              </form>
            </SectionCard>
          </div>

          {/* Live Sent Summons Tracker */}
          <div className="lg:col-span-7">
            <SectionCard title="Live Summon Tracker" subtitle="Real-time delivery, seen, and acknowledgement statuses">
              {sentSummons.length === 0 ? (
                <EmptyState
                  icon={BellAlertIcon}
                  title="No summons sent yet"
                  description="Summon requests you send will appear here with live delivery and response status."
                />
              ) : (
                <div className="space-y-3 max-h-[480px] overflow-y-auto pr-1">
                  {sentSummons.map((s) => (
                    <div
                      key={s.id}
                      data-testid={`sent-summon-${s.id}`}
                      className="p-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-primary">{s.recipientName}</span>
                          <StatusPill tone={STATUS_TONE[s.status] || 'neutral'}>
                            {String(s.status || 'sending').replace(/_/g, ' ').toUpperCase()}
                          </StatusPill>
                          {s.escalatedAt && !s.respondedAt && (
                            <StatusPill tone="danger">ESCALATED</StatusPill>
                          )}
                        </div>
                        <p className="text-xs text-primary">"{s.message}"</p>
                        <div className="flex flex-wrap gap-3 text-[11px] text-secondary">
                          <span>Sent: {new Date(s.sentAt).toLocaleTimeString()}</span>
                          {s.deliveredAt && <span>Delivered: {new Date(s.deliveredAt).toLocaleTimeString()}</span>}
                          {s.seenAt && <span>Seen: {new Date(s.seenAt).toLocaleTimeString()}</span>}
                          {s.responseTimeSeconds != null && (
                            <span className="text-emerald-400 font-medium">
                              Responded in {s.responseTimeSeconds}s
                            </span>
                          )}
                        </div>
                        {s.responseNote && (
                          <p className="text-xs text-amber-400 mt-1">Note: "{s.responseNote}"</p>
                        )}
                      </div>

                      {['sending', 'delivered', 'seen', 'expired'].includes(s.status) && (
                        <button
                          type="button"
                          onClick={() => handleResend(s.id)}
                          className="shrink-0 px-3 py-1.5 rounded-lg border border-[var(--border-color)] hover:bg-[var(--surface-card)] text-xs font-medium text-primary inline-flex items-center gap-1.5"
                        >
                          <ArrowPathIcon className="w-3.5 h-3.5" />
                          Resend
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>
          </div>
        </div>
      )}

      {/* Received Summon History */}
      <SectionCard title="Received Summons" subtitle="Your history of attention requests from leadership">
        {receivedSummons.length === 0 ? (
          <EmptyState icon={BellAlertIcon} title="No received summons" description="You have not received any summon requests." />
        ) : (
          <div className="space-y-2.5">
            {receivedSummons.map((s) => (
              <div
                key={s.id}
                className="p-3.5 rounded-xl border border-[var(--border-color)] bg-[var(--surface-subtle)] flex items-center justify-between gap-4"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-primary">From {s.requesterName}</span>
                    <StatusPill tone={STATUS_TONE[s.status] || 'neutral'}>
                      {String(s.status).replace(/_/g, ' ').toUpperCase()}
                    </StatusPill>
                  </div>
                  <p className="text-xs text-secondary mt-0.5">"{s.message}"</p>
                </div>
                <span className="text-xs text-secondary shrink-0">
                  {new Date(s.sentAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
