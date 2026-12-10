import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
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
  BellAlertIcon
} from '@heroicons/react/24/outline';

const Alerts = () => {
  const { user } = useAuth();
  const location = useLocation();
  const [tab, setTab] = useState(location.state?.activeTab || 'notifications');
  const [alerts, setAlerts] = useState([]);
  const [predictiveAlerts, setPredictiveAlerts] = useState([]);
  const [syncingPredictive, setSyncingPredictive] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [alertFilter, setAlertFilter] = useState('all');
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
      const [aRes, nRes, pRes] = await Promise.all([
        api.get('/alerts'),
        api.get('/notifications'),
        api.get('/ai/alerts/predictive').catch(() => null)
      ]);
      setAlerts(aRes.data.data.alerts || []);
      setNotifications(nRes.data.data.notifications || []);
      setPredictiveAlerts(pRes?.data?.data?.predictiveAlerts || []);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to refresh alerts and notifications.');
    } finally {
      setLoading(false);
    }
  }, []);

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
    try { await api.put(`/notifications/${id}/read`); fetchAll(); } catch {}
  };
  const markAllNotifRead = async () => {
    try { await api.put('/notifications/mark-all-read'); fetchAll(); } catch {}
  };
  const deleteNotif = async (id) => {
    try { await api.delete(`/notifications/${id}`); fetchAll(); } catch {}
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

  if (loading) return <LoadingState label="Loading alerts..." />;

  const unreadNotifs = notifications.filter((n) => !n.read).length;
  const unackAlerts = alerts.filter((a) => !a.acknowledged).length;
  const sevTone = (s) => (s === 'high' ? 'danger' : s === 'medium' ? 'warning' : 'info');

  return (
    <div className="space-y-6" data-testid="alerts-page">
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
          { id: 'alerts', label: `Operational Alerts (${unackAlerts})`, testId: 'tab-alerts' },
          { id: 'predictive', label: `Predictive Radar (${predictiveAlerts.length})`, testId: 'tab-predictive' }
        ]}
      />

      {tab === 'notifications' && (
        notifications.length === 0 ? (
          <EmptyState icon={BellIcon} title="All caught up" description="You have no notifications." />
        ) : (
          <SectionCard
            title="Notifications"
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
              {notifications.map((n) => (
                <div
                  key={n.id}
                  data-testid={`full-notif-${n.id}`}
                  className={`px-5 py-3.5 flex items-start justify-between gap-3 ${n.read ? 'opacity-65' : ''}`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {!n.read && <span className="w-1.5 h-1.5 rounded-full bg-[#d4af37]" />}
                      <p className="text-xs sm:text-sm font-medium text-primary">{n.title}</p>
                    </div>
                    <p className="text-xs text-secondary mt-0.5">{n.message}</p>
                    <p className="text-[11px] text-muted mt-1">{new Date(n.createdAt).toLocaleString()}</p>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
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
        )
      )}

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
              <select value={newAlert.type} onChange={(e) => setNewAlert((p) => ({ ...p, type: e.target.value }))} className="px-3 py-2 text-sm ops-input">
                <option value="OPS_ALERT">Ops Alert</option>
                <option value="INCIDENT_REPORT">Incident</option>
                <option value="INTERNAL_ANNOUNCEMENT">Announcement</option>
              </select>
              <select value={newAlert.severity} onChange={(e) => setNewAlert((p) => ({ ...p, severity: e.target.value }))} className="px-3 py-2 text-sm ops-input">
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
              <input
                value={newAlert.department}
                onChange={(e) => setNewAlert((p) => ({ ...p, department: e.target.value }))}
                className="px-3 py-2 text-sm ops-input"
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
