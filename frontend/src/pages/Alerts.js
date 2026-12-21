import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useNotifications } from '../context/NotificationContext';
import SummonManagerPanel from '../components/notifications/SummonManagerPanel';
import AdminDispatchPanel from '../components/notifications/AdminDispatchPanel';
import NotificationPreferencesPanel from '../components/notifications/NotificationPreferencesPanel';
import { GlassSegmentedControl, GlassSelect } from '../components/ui/LiquidGlass';
import {
  PageHeader,
  SectionCard,
  StatusPill,
  LoadingState,
  ErrorBanner,
  EmptyState,
  OpsModal,
  OpsTabs
} from '../components/OpsUI';
import {
  CheckCircleIcon,
  BellIcon,
  TrashIcon,
  CheckIcon,
  PlusIcon,
  BellAlertIcon,
  ArchiveBoxIcon,
  MagnifyingGlassIcon,
  ArrowTopRightOnSquareIcon
} from '@heroicons/react/24/outline';

const NOTIF_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'summon', label: 'Summons' },
  { id: 'meeting', label: 'Meetings' },
  { id: 'task', label: 'Tasks' },
  { id: 'reminder', label: 'Reminders' },
  { id: 'announcement', label: 'Announcements' },
  { id: 'alert', label: 'Alerts' },
  { id: 'system', label: 'System' }
];

const Alerts = () => {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const {
    notifications: liveNotifications,
    unreadCount: liveUnreadCount,
    activeSummons,
    markAsRead: ctxMarkRead,
    markAllAsRead: ctxMarkAllRead,
    acknowledgeNotification: ctxAckNotif,
    archiveNotification: ctxArchiveNotif,
    deleteNotification: ctxDeleteNotif,
    clearHistory: ctxClearHistory,
    refreshNotifications
  } = useNotifications();

  const [tab, setTab] = useState(location.state?.activeTab || 'notifications');
  const [alerts, setAlerts] = useState([]);
  const [predictiveAlerts, setPredictiveAlerts] = useState([]);
  const [syncingPredictive, setSyncingPredictive] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [alertFilter, setAlertFilter] = useState('all');
  const [notifStatusFilter, setNotifStatusFilter] = useState('all');
  const [notifCategory, setNotifCategory] = useState('all');
  const [notifPriority, setNotifPriority] = useState('all');
  const [notifSearch, setNotifSearch] = useState('');
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newAlert, setNewAlert] = useState({
    title: '',
    message: '',
    severity: 'medium',
    department: 'all',
    type: 'OPS_ALERT'
  });

  const canManage = user?.role === 'admin' || user?.role === 'manager';

  const fetchAll = useCallback(async () => {
    setError('');
    try {
      const [aRes, pRes] = await Promise.all([
        api.get('/alerts'),
        api.get('/ai/alerts/predictive').catch(() => null),
        refreshNotifications().catch(() => null)
      ]);
      setAlerts(aRes.data.data.alerts || []);
      setPredictiveAlerts(pRes?.data?.data?.predictiveAlerts || []);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to refresh alerts and notifications.');
    } finally {
      setLoading(false);
    }
  }, [refreshNotifications]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    if (location.state?.activeTab) {
      setTab(location.state.activeTab);
    }
    if (location.state?.refreshAt) {
      fetchAll();
    }
  }, [location.state?.activeTab, location.state?.refreshAt, fetchAll]);

  const syncPredictiveToAlerts = async () => {
    setSyncingPredictive(true);
    setSyncMessage('');
    setError('');
    try {
      const res = await api.post('/ai/alerts/predictive/sync');
      const d = res.data?.data;
      setSyncMessage(`Evaluated ${d.evaluated} detection(s): published ${d.createdCount}, skipped ${d.skippedDuplicatesCount} duplicate(s).`);
      await fetchAll();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to publish predictive alerts.');
    } finally {
      setSyncingPredictive(false);
    }
  };

  const acknowledgeAlert = async (id) => {
    try {
      await api.put(`/alerts/${id}/acknowledge`);
      fetchAll();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to acknowledge alert.');
    }
  };

  const resolveAlert = async (id) => {
    try {
      await api.put(`/alerts/${id}/resolve`);
      fetchAll();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to resolve alert.');
    }
  };

  const markNotifRead = async (id) => {
    try { await ctxMarkRead(id); } catch {}
  };
  const markAllNotifRead = async () => {
    try { await ctxMarkAllRead(); } catch {}
  };
  const deleteNotif = async (id) => {
    try { await ctxDeleteNotif(id); } catch {}
  };

  const createAlert = async () => {
    try {
      await api.post('/alerts', { ...newAlert, priority: newAlert.severity });
      setShowCreateModal(false);
      setNewAlert({ title: '', message: '', severity: 'medium', department: 'all', type: 'OPS_ALERT' });
      fetchAll();
      setTab('alerts');
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to create alert.');
    }
  };

  const filteredAlerts = useMemo(() => {
    if (alertFilter === 'unack') return alerts.filter((a) => !a.acknowledged && a.status === 'active');
    if (alertFilter === 'high') return alerts.filter((a) => a.severity === 'high' && a.status === 'active');
    if (alertFilter === 'resolved') return alerts.filter((a) => a.status === 'resolved');
    return alerts;
  }, [alerts, alertFilter]);

  const filteredNotifications = useMemo(() => {
    const q = notifSearch.trim().toLowerCase();
    return liveNotifications.filter((n) => {
      if (notifStatusFilter === 'unread' && n.read) return false;
      if (notifStatusFilter === 'read' && !n.read) return false;
      if (notifStatusFilter === 'important' && !['high', 'critical'].includes(n.priority) && n.category !== 'summon') {
        return false;
      }
      if (notifCategory !== 'all') {
        const cat = n.category === 'meeting_reminder' ? 'meeting' : n.category;
        if (cat !== notifCategory) return false;
      }
      if (notifPriority !== 'all' && n.priority !== notifPriority) return false;
      if (q) {
        const hay = `${n.title || ''} ${n.message || ''} ${n.sender?.name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [liveNotifications, notifStatusFilter, notifCategory, notifPriority, notifSearch]);

  if (loading) return <LoadingState label="Loading alerts..." />;

  const unreadNotifs = liveUnreadCount;
  const unackAlerts = alerts.filter((a) => !a.acknowledged).length;
  const sevTone = (s) => (s === 'high' || s === 'critical' ? 'danger' : s === 'medium' ? 'warning' : 'info');

  return (
    <div className="space-y-6 min-w-0 max-w-full overflow-x-hidden" data-testid="alerts-page">
      <PageHeader
        icon={BellAlertIcon}
        eyebrow="Operations Monitoring"
        title="Alerts & Notifications"
        subtitle="Personal notifications, active operational alerts, and predictive AI detections"
        actions={
          canManage && (
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
            >
              <PlusIcon className="w-3.5 h-3.5" /> Create Alert
            </button>
          )
        }
      />

      <ErrorBanner message={error} onRetry={fetchAll} />

      <OpsTabs
        activeTab={tab}
        onChange={setTab}
        layoutGroup="alerts-tabs"
        tabs={[
          { id: 'notifications', label: `Notifications (${unreadNotifs})`, testId: 'tab-notifications' },
          { id: 'summons', label: `Employee Summons${activeSummons.length > 0 ? ` (${activeSummons.length})` : ''}`, testId: 'tab-summons' },
          ...(canManage ? [{ id: 'dispatch', label: 'Broadcast & Audit', testId: 'tab-dispatch' }] : []),
          { id: 'alerts', label: `Operational Alerts (${unackAlerts})`, testId: 'tab-alerts' },
          { id: 'predictive', label: `Predictive Radar (${predictiveAlerts.length})`, testId: 'tab-predictive' },
          { id: 'preferences', label: 'Preferences', testId: 'tab-preferences' }
        ]}
      />

      {tab === 'notifications' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <GlassSegmentedControl
              layoutId="notif-status-lens"
              ariaLabel="Notification Status Filter"
              value={notifStatusFilter}
              onChange={setNotifStatusFilter}
              options={[
                { value: 'all', label: 'All' },
                { value: 'unread', label: `Unread (${unreadNotifs})` },
                { value: 'read', label: 'Read' },
                { value: 'important', label: 'Important' }
              ]}
            />
            <div className="flex items-center gap-2">
              {liveNotifications.some((n) => n.read) && (
                <button
                  type="button"
                  onClick={() => setShowClearConfirm(true)}
                  className="px-3 py-1.5 rounded-full ops-btn-secondary text-xs"
                >
                  Clear Read History
                </button>
              )}
            </div>
          </div>

          {/* Category, Priority & Search Filter Bar */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {NOTIF_CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setNotifCategory(c.id)}
                  className={`px-3 py-1 rounded-full text-xs font-medium transition-all ${
                    notifCategory === c.id
                      ? 'liquid-glass-pill-active text-primary'
                      : 'glass-btn-ghost text-secondary hover:text-primary'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <div className="relative flex-1 sm:w-56">
                <MagnifyingGlassIcon className="w-4 h-4 text-secondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={notifSearch}
                  onChange={(e) => setNotifSearch(e.target.value)}
                  placeholder="Search notifications..."
                  className="w-full pl-9 pr-3 py-2 text-xs ops-input !rounded-xl"
                />
              </div>
              <GlassSelect
                testId="alerts-priority-filter"
                ariaLabel="Filter notifications by priority"
                className="w-40"
                value={notifPriority}
                onChange={setNotifPriority}
                options={[
                  { value: 'all', label: 'All Priorities' },
                  { value: 'critical', label: 'Critical' },
                  { value: 'high', label: 'High' },
                  { value: 'normal', label: 'Normal' },
                  { value: 'informational', label: 'Informational' }
                ]}
              />
            </div>
          </div>

          {filteredNotifications.length === 0 ? (
            <EmptyState icon={BellIcon} title="All caught up" description="No notifications match your current filters." />
          ) : (
            <SectionCard
              title="Notification Centre"
              action={
                unreadNotifs > 0 && (
                  <button
                    type="button"
                    data-testid="alerts-page-mark-all"
                    onClick={markAllNotifRead}
                    className="text-xs text-[#d4af37] hover:underline"
                  >
                    Mark all read ({unreadNotifs})
                  </button>
                )
              }
            >
              <div className="divide-y app-border">
                {filteredNotifications.map((n) => (
                  <div
                    key={n.id}
                    data-testid={`full-notif-${n.id}`}
                    className={`px-5 py-3.5 flex items-start justify-between gap-3 ${n.read ? 'opacity-70' : ''}`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        {!n.read && <span className="w-1.5 h-1.5 rounded-full bg-[#d4af37]" />}
                        <StatusPill
                          label={String(n.priority || 'normal').toUpperCase()}
                          tone={n.priority === 'critical' ? 'danger' : n.priority === 'high' ? 'warning' : 'info'}
                        />
                        <span className="text-[11px] uppercase tracking-wider text-muted">{n.category}</span>
                        <p className="text-xs sm:text-sm font-medium text-primary">{n.title}</p>
                      </div>
                      <p className="text-xs text-secondary">{n.message}</p>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted pt-0.5">
                        <span>{new Date(n.createdAt).toLocaleString()}</span>
                        {n.sender?.name && <span>From: {n.sender.name}</span>}
                        {n.deliveryStatus && <span>Status: {n.deliveryStatus}</span>}
                        {n.metadata?.meetingLink && (
                          <a
                            href={n.metadata.meetingLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-emerald-400 hover:underline inline-flex items-center gap-1 font-medium"
                          >
                            Join Meeting <ArrowTopRightOnSquareIcon className="w-3 h-3" />
                          </a>
                        )}
                        {n.actionUrl && (
                          <button
                            type="button"
                            onClick={() => navigate(n.actionUrl)}
                            className="text-[#d4af37] hover:underline font-medium"
                          >
                            Open →
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {n.requiresAcknowledgement && !n.acknowledged && (
                        <button
                          type="button"
                          onClick={() => ctxAckNotif(n.id, 'acknowledged')}
                          className="px-2 py-1 rounded-md bg-amber-500/20 text-amber-400 text-[11px] font-semibold hover:bg-amber-500/30"
                        >
                          Ack
                        </button>
                      )}
                      {!n.read && (
                        <button
                          type="button"
                          data-testid={`full-mark-read-${n.id}`}
                          onClick={() => markNotifRead(n.id)}
                          className="p-1.5 text-muted hover:text-[#d4af37] rounded-md"
                          title="Mark as read"
                        >
                          <CheckIcon className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => ctxArchiveNotif(n.id)}
                        className="p-1.5 text-muted hover:text-sky-400 rounded-md"
                        title="Archive"
                      >
                        <ArchiveBoxIcon className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        data-testid={`full-delete-${n.id}`}
                        onClick={() => deleteNotif(n.id)}
                        className="p-1.5 text-muted hover:text-red-400 rounded-md"
                        title="Delete"
                      >
                        <TrashIcon className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </SectionCard>
          )}
        </div>
      )}

      {tab === 'summons' && <SummonManagerPanel />}
      {tab === 'dispatch' && canManage && <AdminDispatchPanel />}
      {tab === 'preferences' && <NotificationPreferencesPanel />}

      {tab === 'alerts' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {[
              { id: 'all', label: `All (${alerts.length})` },
              { id: 'unack', label: `Unacknowledged (${unackAlerts})` },
              { id: 'high', label: 'High Severity' },
              { id: 'resolved', label: 'Resolved' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setAlertFilter(f.id)}
                className={`px-3 py-1 rounded-md text-xs font-medium border transition-colors ${
                  alertFilter === f.id
                    ? 'bg-[#d4af37]/10 border-[#d4af37]/30 text-[#d4af37]'
                    : 'surface-bg app-border text-secondary hover:text-primary'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {filteredAlerts.length === 0 ? (
            <EmptyState icon={CheckCircleIcon} title="No matching alerts" description="No alerts match the current filter." />
          ) : (
            <SectionCard>
              <div className="divide-y app-border">
                {filteredAlerts.map((alert) => (
                  <div key={alert.id} data-testid={`alert-${alert.id}`} className="px-5 py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <StatusPill label={alert.severity} tone={sevTone(alert.severity)} />
                        <span className="text-xs sm:text-sm font-medium text-primary">{alert.title || alert.type}</span>
                        {alert.acknowledged && <StatusPill label="Acknowledged" tone="success" />}
                        {alert.status === 'resolved' && <StatusPill label="Resolved" tone="neutral" />}
                      </div>
                      <p className="text-xs text-secondary">{alert.message}</p>
                      <p className="text-[11px] text-muted">{new Date(alert.createdAt).toLocaleString()}</p>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      {!alert.acknowledged && (
                        <button
                          type="button"
                          data-testid={`ack-alert-${alert.id}`}
                          onClick={() => acknowledgeAlert(alert.id)}
                          className="ops-btn-primary px-3 py-1.5 rounded-md text-xs"
                        >
                          Acknowledge
                        </button>
                      )}
                      {canManage && alert.status !== 'resolved' && (
                        <button
                          type="button"
                          onClick={() => resolveAlert(alert.id)}
                          className="ops-btn-secondary px-3 py-1.5 rounded-md text-xs"
                        >
                          Resolve
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </SectionCard>
          )}
        </div>
      )}

      {tab === 'predictive' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-muted">
              Predictive risks derived from deadlines, workloads, dependency blockers, and unresolved items.
            </p>
            {canManage && (
              <button
                type="button"
                onClick={syncPredictiveToAlerts}
                disabled={syncingPredictive}
                className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs whitespace-nowrap"
              >
                {syncingPredictive ? 'Publishing...' : 'Publish Alerts'}
              </button>
            )}
          </div>
          {syncMessage && (
            <div className="px-4 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-400">
              {syncMessage}
            </div>
          )}
          {predictiveAlerts.length === 0 ? (
            <EmptyState icon={CheckCircleIcon} title="No predictive risks detected" description="Schedules and workloads show no active warnings." />
          ) : (
            <SectionCard>
              <div className="divide-y app-border">
                {predictiveAlerts.map((pred) => (
                  <div key={pred.sourceKey} className="px-5 py-4 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs sm:text-sm font-medium text-primary">{pred.title}</p>
                      <StatusPill label={pred.severity} tone={sevTone(pred.severity)} />
                    </div>
                    <p className="text-xs text-secondary">{pred.reason}</p>
                    <p className="text-[11px] text-muted">Basis: {pred.basisExplanation}</p>
                    <div className="flex items-center justify-between pt-1 text-xs">
                      <span className="text-[#d4af37]">{pred.recommendedAction}</span>
                      {pred.moduleRoute && <Link to={pred.moduleRoute} className="text-secondary hover:text-primary">Open →</Link>}
                    </div>
                  </div>
                ))}
              </div>
            </SectionCard>
          )}
        </div>
      )}

      {showClearConfirm && (
        <OpsModal onClose={() => setShowClearConfirm(false)} title="Clear Read Notifications">
          <p className="text-xs sm:text-sm text-secondary">
            This will permanently remove your read notification history. Unread notifications and unacknowledged critical alerts will be preserved.
          </p>
          <div className="flex justify-end gap-2 mt-5">
            <button
              type="button"
              onClick={() => setShowClearConfirm(false)}
              className="px-4 py-1.5 text-xs rounded-full ops-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                await ctxClearHistory({ onlyRead: true });
                setShowClearConfirm(false);
              }}
              className="px-4 py-1.5 text-xs rounded-full ops-btn-danger"
            >
              Clear Read History
            </button>
          </div>
        </OpsModal>
      )}

      {showCreateModal && (
        <OpsModal onClose={() => setShowCreateModal(false)} title="Create Operational Alert" wide>
          <div className="space-y-3">
            <input
              value={newAlert.title}
              onChange={(e) => setNewAlert((p) => ({ ...p, title: e.target.value }))}
              className="w-full px-3 py-2 text-sm ops-input"
              placeholder="Alert title"
            />
            <textarea
              value={newAlert.message}
              onChange={(e) => setNewAlert((p) => ({ ...p, message: e.target.value }))}
              className="w-full px-3 py-2 text-sm ops-input min-h-24"
              placeholder="Alert details"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <GlassSelect
                testId="create-alert-type-select"
                ariaLabel="Alert type"
                value={newAlert.type}
                onChange={(val) => setNewAlert((p) => ({ ...p, type: val }))}
                options={[
                  { value: 'OPS_ALERT', label: 'Ops Alert' },
                  { value: 'INCIDENT_REPORT', label: 'Incident' },
                  { value: 'INTERNAL_ANNOUNCEMENT', label: 'Announcement' }
                ]}
              />
              <GlassSelect
                testId="create-alert-severity-select"
                ariaLabel="Alert severity"
                value={newAlert.severity}
                onChange={(val) => setNewAlert((p) => ({ ...p, severity: val }))}
                options={[
                  { value: 'low', label: 'Low' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High' }
                ]}
              />
              <input
                value={newAlert.department}
                onChange={(e) => setNewAlert((p) => ({ ...p, department: e.target.value }))}
                className="px-3 py-2 text-sm ops-input !rounded-xl"
                placeholder="Department"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-4">
            <button type="button" onClick={() => setShowCreateModal(false)} className="px-3.5 py-2 text-xs rounded-lg ops-btn-secondary">Cancel</button>
            <button type="button" onClick={createAlert} disabled={!newAlert.title.trim() || !newAlert.message.trim()} className="px-3.5 py-2 text-xs rounded-lg ops-btn-primary">
              Create
            </button>
          </div>
        </OpsModal>
      )}
    </div>
  );
};

export default Alerts;
