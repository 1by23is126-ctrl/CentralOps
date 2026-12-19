import React, { useState, useEffect, useMemo } from 'react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useNotifications } from '../../context/NotificationContext';
import { SectionCard } from '../OpsUI';
import { GlassSelect } from '../ui/LiquidGlass';
import {
  BellRing,
  Search,
  RefreshCw,
  Send,
  MapPin,
  Clock
} from 'lucide-react';

const PRIORITY_OPTIONS = [
  { value: 'high', label: 'High Priority' },
  { value: 'critical', label: 'Critical (Urgent)' },
  { value: 'normal', label: 'Normal' }
];

const STATUS_DOT = {
  sending: 'bg-slate-400',
  delivered: 'bg-sky-400',
  seen: 'bg-[color:var(--gold-champagne)]',
  acknowledged: 'bg-emerald-400',
  on_my_way: 'bg-emerald-400',
  unavailable: 'bg-amber-400',
  expired: 'bg-rose-400'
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

  const employeeOptions = useMemo(
    () =>
      filteredEmployees.map((emp) => ({
        value: String(emp.userId),
        label: `${emp.name} · ${emp.department || 'General'}${
          onlineUserIds.has(String(emp.userId)) ? ' (Online)' : ''
        }`
      })),
    [filteredEmployees, onlineUserIds]
  );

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
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Manual Summon Composer */}
          <div className="lg:col-span-5 flex flex-col">
            <SectionCard
              title="Summon Employee"
              subtitle="Dispatch an immediate attention request"
              className="!overflow-visible flex-1"
            >
              <form onSubmit={handleSend} className="p-5 space-y-4">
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

                <div className="space-y-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                    Find & Select Employee
                  </label>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" strokeWidth={1.75} />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter by name, department, or role..."
                      className="w-full pl-9 pr-3 py-2 ops-input !rounded-xl text-xs"
                    />
                  </div>
                  <GlassSelect
                    testId="summon-employee-select"
                    ariaLabel="Select employee to summon"
                    placeholder={
                      employeeOptions.length > 0
                        ? `Select employee (${employeeOptions.length} available)`
                        : 'No matching employees'
                    }
                    value={selectedUserId}
                    onChange={setSelectedUserId}
                    options={employeeOptions}
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                    Request Message
                  </label>
                  <textarea
                    rows={3}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    required
                    data-testid="summon-message-input"
                    className="w-full px-3.5 py-2.5 ops-input !rounded-xl text-xs sm:text-[13px] leading-relaxed"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                      Location (Optional)
                    </label>
                    <div className="relative">
                      <MapPin className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" strokeWidth={1.75} />
                      <input
                        type="text"
                        value={location}
                        onChange={(e) => setLocation(e.target.value)}
                        placeholder="e.g. Conference Room A"
                        className="w-full pl-8 pr-3 py-2 ops-input !rounded-xl text-xs"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                      Priority
                    </label>
                    <GlassSelect
                      testId="summon-priority-select"
                      ariaLabel="Summon priority"
                      value={priority}
                      onChange={setPriority}
                      options={PRIORITY_OPTIONS}
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={sending}
                  data-testid="send-summon-btn"
                  className="w-full py-2.5 px-4 rounded-full ops-btn-primary text-xs sm:text-[13px] flex items-center justify-center gap-2"
                >
                  <Send className="w-3.5 h-3.5" strokeWidth={1.9} />
                  <span>{sending ? 'Sending Summon...' : 'Send Immediate Summon'}</span>
                </button>
              </form>
            </SectionCard>
          </div>

          {/* Live Summon Tracker */}
          <div className="lg:col-span-7 flex flex-col">
            <SectionCard
              title="Live Summon Tracker"
              subtitle="Real-time delivery, seen, and acknowledgement telemetry"
              className="flex-1"
            >
              {sentSummons.length === 0 ? (
                <div className="py-16 px-6 text-center">
                  <div className="w-10 h-10 rounded-full glass-icon-btn mx-auto mb-3">
                    <BellRing className="w-4 h-4 text-[color:var(--gold-champagne)]" strokeWidth={1.75} />
                  </div>
                  <p className="text-sm font-semibold text-primary">No active summons dispatched</p>
                  <p className="text-xs text-secondary mt-1 max-w-sm mx-auto leading-relaxed">
                    Dispatched attention requests will appear here with live delivery, seen, and employee response timestamps.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-[color:var(--glass-border-subtle)] max-h-[460px] overflow-y-auto">
                  {sentSummons.map((s) => (
                    <div
                      key={s.id}
                      data-testid={`sent-summon-${s.id}`}
                      className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[color:var(--glass-pill-hover)] transition-colors"
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <span className="font-semibold text-sm text-primary">{s.recipientName}</span>
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10.5px] font-medium bg-[color:var(--glass-icon-bg)] border border-[color:var(--glass-border-subtle)] text-secondary uppercase tracking-wider">
                            <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[s.status] || 'bg-slate-400'}`} />
                            {String(s.status || 'sending').replace(/_/g, ' ')}
                          </span>
                          {s.escalatedAt && !s.respondedAt && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider bg-rose-500/15 text-rose-300 border border-rose-500/25">
                              Escalated
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-secondary leading-relaxed">"{s.message}"</p>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" strokeWidth={1.75} />
                            Sent {new Date(s.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                          {s.deliveredAt && (
                            <span>Delivered {new Date(s.deliveredAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          )}
                          {s.seenAt && (
                            <span>Seen {new Date(s.seenAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          )}
                          {s.responseTimeSeconds != null && (
                            <span className="text-[color:var(--gold-champagne)] font-medium">
                              Responded in {s.responseTimeSeconds}s
                            </span>
                          )}
                        </div>
                        {s.responseNote && (
                          <p className="text-xs text-[color:var(--gold-champagne)]">Note: "{s.responseNote}"</p>
                        )}
                      </div>

                      {['sending', 'delivered', 'seen', 'expired'].includes(s.status) && (
                        <button
                          type="button"
                          onClick={() => handleResend(s.id)}
                          className="shrink-0 px-3.5 py-1.5 rounded-full ops-btn-secondary text-xs inline-flex items-center gap-1.5"
                        >
                          <RefreshCw className="w-3 h-3" strokeWidth={1.75} />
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
      <SectionCard title="Received Summons" subtitle="History of attention requests directed to you">
        {receivedSummons.length === 0 ? (
          <div className="py-10 px-6 text-center">
            <p className="text-xs font-medium text-primary">No received summons</p>
            <p className="text-[11px] text-muted mt-0.5">You have not received any attention requests.</p>
          </div>
        ) : (
          <div className="divide-y divide-[color:var(--glass-border-subtle)]">
            {receivedSummons.map((s) => (
              <div
                key={s.id}
                className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-[color:var(--glass-pill-hover)] transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5">
                    <span className="text-xs sm:text-sm font-semibold text-primary">From {s.requesterName}</span>
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[color:var(--glass-icon-bg)] border border-[color:var(--glass-border-subtle)] text-secondary uppercase tracking-wider">
                      <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[s.status] || 'bg-slate-400'}`} />
                      {String(s.status).replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="text-xs text-secondary mt-0.5 truncate">"{s.message}"</p>
                </div>
                <span className="text-[11px] text-muted shrink-0">
                  {new Date(s.sentAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
