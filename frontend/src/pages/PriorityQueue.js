import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import {
  PageHeader,
  MetricStrip,
  SectionCard,
  StatusPill,
  LoadingState,
  ErrorBanner,
  EmptyState,
  OpsDrawer
} from '../components/OpsUI';
import { ArrowPathIcon, CheckCircleIcon, FunnelIcon, BoltIcon, ExclamationTriangleIcon, LinkIcon, SparklesIcon } from '@heroicons/react/24/outline';

const PriorityQueue = () => {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updatingId, setUpdatingId] = useState(null);
  const [urgencyFilter, setUrgencyFilter] = useState('all');
  const [showFilters, setShowFilters] = useState(false);
  const [selectedTask, setSelectedTask] = useState(null);
  const canManage = user?.role === 'admin' || user?.role === 'manager';

  const fetchQueue = useCallback(async () => {
    setError('');
    try {
      const res = await api.get('/ai/priority-queue');
      setData(res.data?.data || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load priority queue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchQueue();
  }, [fetchQueue]);

  const applyRecommendedPriority = async (task, e) => {
    if (e) e.stopPropagation();
    setUpdatingId(task.id);
    setError('');
    try {
      await api.put(`/tasks/${task.id}`, { priority: task.recommendedPriority });
      await fetchQueue();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to update task priority.');
    } finally {
      setUpdatingId(null);
    }
  };

  const filteredQueue = useMemo(() => {
    const list = data?.queue || [];
    if (urgencyFilter === 'critical') return list.filter((q) => q.urgencyLabel === 'critical');
    if (urgencyFilter === 'urgent') return list.filter((q) => q.urgencyLabel === 'urgent' || q.urgencyLabel === 'critical');
    if (urgencyFilter === 'blocked') return list.filter((q) => q.blockedBy?.length > 0);
    return list;
  }, [data, urgencyFilter]);

  if (loading) return <LoadingState label="Ranking active priorities..." />;

  const toneFor = (label) => {
    if (label === 'critical') return 'danger';
    if (label === 'urgent') return 'warning';
    if (label === 'elevated') return 'info';
    return 'neutral';
  };

  return (
    <div className="space-y-6" data-testid="priority-queue-page">
      <PageHeader
        icon={BoltIcon}
        eyebrow="Task Intelligence"
        title="Priority Queue"
        subtitle="Active deliverables ranked by deadline proximity, importance, progress lag, and dependency blockers"
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((p) => !p)}
              className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
            >
              <FunnelIcon className="w-3.5 h-3.5" /> Filter
            </button>
            <button
              type="button"
              onClick={fetchQueue}
              className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
            >
              <ArrowPathIcon className="w-3.5 h-3.5" /> Refresh
            </button>
          </div>
        }
      />

      <ErrorBanner message={error} onRetry={fetchQueue} />

      {data?.summary && (
        <MetricStrip
          items={[
            { label: 'Active Tasks', value: data.summary.totalActive, tone: 'blue', icon: BoltIcon },
            { label: 'Critical', value: data.summary.criticalCount, tone: data.summary.criticalCount > 0 ? 'danger' : 'emerald', icon: ExclamationTriangleIcon },
            { label: 'Blocked', value: data.summary.blockedCount, tone: data.summary.blockedCount > 0 ? 'warning' : 'neutral', icon: LinkIcon },
            { label: 'Reprioritize', value: data.summary.reprioritizeSuggested, tone: 'gold', icon: SparklesIcon }
          ]}
        />
      )}

      {showFilters && (
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'all', label: 'All Active' },
            { id: 'critical', label: 'Critical Only' },
            { id: 'urgent', label: 'Critical & Urgent' },
            { id: 'blocked', label: 'Blocked by Dependencies' }
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setUrgencyFilter(f.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                urgencyFilter === f.id
                  ? 'bg-[color:var(--gold-soft)] border-[color:var(--border-strong)] text-[color:var(--gold-champagne)]'
                  : 'surface-bg app-border text-secondary hover:text-primary'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}

      {!filteredQueue.length ? (
        <EmptyState
          icon={CheckCircleIcon}
          title="No matching tasks in queue"
          description="All active tasks for this filter have been resolved."
        />
      ) : (
        <SectionCard>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b app-border text-[11px] font-medium text-muted">
                  <th className="px-5 py-3">Rank</th>
                  <th className="px-5 py-3">Task</th>
                  <th className="px-5 py-3">Severity</th>
                  <th className="px-5 py-3">Deadline</th>
                  <th className="px-5 py-3">Assignee</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y app-border text-xs sm:text-sm">
                {filteredQueue.map((item, idx) => (
                  <tr
                    key={item.id}
                    onClick={() => setSelectedTask(item)}
                    className="hover:bg-[color:var(--bg-muted)]/60 cursor-pointer transition-colors"
                  >
                    <td className="px-5 py-3.5 text-xs font-semibold text-[#e8cf88] kpi-number w-14">#{idx + 1}</td>
                    <td className="px-5 py-3.5">
                      <p className="font-medium text-primary">{item.title}</p>
                      <p className="text-[11px] text-muted mt-0.5">
                        {item.reasons[0] || item.projectName}
                        {item.blockedBy.length > 0 ? ` · ${item.blockedBy.length} blocker(s)` : ''}
                      </p>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <StatusPill label={`${item.urgencyLabel} (${item.priorityScore})`} tone={toneFor(item.urgencyLabel)} />
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-xs text-secondary">
                      {item.deadline ? new Date(item.deadline).toLocaleDateString() : '—'}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-xs text-secondary">{item.assigneeName}</td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap">
                      {canManage && item.priorityMismatch ? (
                        <button
                          type="button"
                          disabled={updatingId === item.id}
                          onClick={(e) => applyRecommendedPriority(item, e)}
                          className="ops-btn-primary px-2.5 py-1 rounded-md text-[11px]"
                        >
                          {updatingId === item.id ? 'Saving...' : `Set ${item.recommendedPriority}`}
                        </button>
                      ) : (
                        <span className="text-xs text-muted">Inspect →</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      <OpsDrawer
        open={Boolean(selectedTask)}
        onClose={() => setSelectedTask(null)}
        title={selectedTask?.title || ''}
        subtitle={selectedTask ? `${selectedTask.projectName} · Priority score ${selectedTask.priorityScore}/100` : ''}
      >
        {selectedTask && (
          <div className="space-y-5 text-xs sm:text-sm">
            <div className="grid grid-cols-2 gap-3 p-3.5 rounded-lg muted-bg border app-border text-xs">
              <div>
                <p className="text-muted">Assignee</p>
                <p className="font-medium text-primary mt-0.5">{selectedTask.assigneeName}</p>
              </div>
              <div>
                <p className="text-muted">Deadline</p>
                <p className="font-medium text-primary mt-0.5">
                  {selectedTask.deadline ? new Date(selectedTask.deadline).toLocaleDateString() : '—'}
                </p>
              </div>
              <div>
                <p className="text-muted">Current Priority</p>
                <p className="font-medium text-primary mt-0.5 capitalize">{selectedTask.currentPriority}</p>
              </div>
              <div>
                <p className="text-muted">Progress</p>
                <p className="font-medium text-primary mt-0.5">{selectedTask.progress}%</p>
              </div>
            </div>

            {selectedTask.description && (
              <div>
                <h4 className="text-xs font-medium text-muted mb-1">Description</h4>
                <p className="text-xs sm:text-sm text-secondary leading-relaxed">{selectedTask.description}</p>
              </div>
            )}

            <div>
              <h4 className="text-xs font-medium text-muted mb-2">Scoring Breakdown</h4>
              <ul className="space-y-1.5 text-xs text-secondary">
                {selectedTask.reasons.map((r) => (
                  <li key={r} className="px-3 py-2 rounded-lg muted-bg border app-border">
                    {r}
                  </li>
                ))}
              </ul>
            </div>

            {selectedTask.blockedBy?.length > 0 && (
              <div>
                <h4 className="text-xs font-medium text-amber-400 mb-2">Blocking Dependencies</h4>
                <div className="space-y-1.5">
                  {selectedTask.blockedBy.map((dep) => (
                    <div key={dep.id} className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-primary">
                      #{dep.id} {dep.title} ({dep.status})
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </OpsDrawer>
    </div>
  );
};

export default PriorityQueue;
