import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import {
  PageHeader,
  SectionCard,
  StatusPill,
  LoadingState,
  ErrorBanner,
  EmptyState,
  OpsModal,
  OpsDrawer,
  OpsTabs,
  SpotlightCard
} from '../components/OpsUI';
import {
  ClipboardDocumentListIcon,
  PlusIcon,
  TrashIcon,
  MagnifyingGlassIcon,
  FunnelIcon,
  SparklesIcon,
  BoltIcon,
  ClockIcon,
  ChevronDownIcon
} from '@heroicons/react/24/outline';
import { MOTION_DURATION, MOTION_EASE } from '../lib/motion';

const KANBAN_COLUMNS = [
  { id: 'pending', label: 'Pending / Overdue', tone: 'warning', statuses: ['pending', 'overdue'] },
  { id: 'in-progress', label: 'In Progress / Review', tone: 'info', statuses: ['in-progress', 'in-review'] },
  { id: 'blocked', label: 'Blocked', tone: 'danger', statuses: ['blocked'] },
  { id: 'completed', label: 'Completed', tone: 'success', statuses: ['completed'] }
];

const Tasks = () => {
  const { user } = useAuth();
  const [tasks, setTasks] = useState([]);
  const [employeeNames, setEmployeeNames] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [viewMode, setViewMode] = useState('kanban');
  const [showAssign, setShowAssign] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [selectedTask, setSelectedTask] = useState(null);
  const [expandedCardId, setExpandedCardId] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisMsg, setAnalysisMsg] = useState('');

  // Drag-and-drop state
  const [draggedTaskId, setDraggedTaskId] = useState(null);
  const [dragOverCol, setDragOverCol] = useState(null);

  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [sortBy, setSortBy] = useState('deadline');

  const canAssign = user?.role === 'admin' || user?.role === 'manager';

  const fetchTasks = useCallback(async () => {
    setError('');
    try {
      const params = user?.role === 'employee' ? { assignedTo: user.id } : {};
      const [taskRes, empRes] = await Promise.all([
        api.get('/tasks', { params }),
        canAssign ? api.get('/employees').catch(() => null) : Promise.resolve(null)
      ]);
      setTasks(taskRes.data?.data?.tasks || []);
      if (empRes?.data?.data?.employees) {
        const map = {};
        empRes.data.data.employees.forEach((e) => {
          map[String(e.userId)] = e.name;
        });
        setEmployeeNames(map);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load tasks.');
    } finally {
      setLoading(false);
    }
  }, [user?.role, user?.id, canAssign]);

  useEffect(() => {
    fetchTasks();
  }, [fetchTasks]);

  const updateTask = useCallback(
    async (taskId, updates) => {
      setError('');
      const prevTasks = tasks;
      // Optimistic state transition for responsive drag-and-drop
      setTasks((curr) => curr.map((t) => (t.id === taskId ? { ...t, ...updates } : t)));
      if (selectedTask?.id === taskId) {
        setSelectedTask((prev) => (prev ? { ...prev, ...updates } : null));
      }
      try {
        await api.put(`/tasks/${taskId}`, updates);
        await fetchTasks();
      } catch (err) {
        setTasks(prevTasks);
        setError(err.response?.data?.message || 'Failed to update task.');
      }
    },
    [fetchTasks, selectedTask?.id, tasks]
  );

  const deleteTask = useCallback(
    async (taskId) => {
      if (!window.confirm('Delete this task?')) return;
      setError('');
      try {
        await api.delete(`/tasks/${taskId}`);
        if (selectedTask?.id === taskId) setSelectedTask(null);
        await fetchTasks();
      } catch (err) {
        setError(err.response?.data?.message || 'Failed to delete task.');
      }
    },
    [fetchTasks, selectedTask?.id]
  );

  const runDelayRiskAnalysis = async () => {
    setAnalyzing(true);
    setAnalysisMsg('');
    setError('');
    try {
      const res = await api.post('/tasks/ai-analysis');
      setAnalysisMsg(`Risk scan complete: ${res.data?.data?.tasksAnalyzed || 0} active task(s) evaluated.`);
      await fetchTasks();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to run risk scan.');
    } finally {
      setAnalyzing(false);
    }
  };

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = tasks.filter((t) => {
      const matchQuery = !q || `${t.title} ${t.description} ${t.projectName || ''}`.toLowerCase().includes(q);
      const matchStatus = statusFilter === 'all' || t.status === statusFilter;
      const matchPriority = priorityFilter === 'all' || t.priority === priorityFilter;
      return matchQuery && matchStatus && matchPriority;
    });

    const pRank = { critical: 0, high: 1, medium: 2, low: 3 };
    list.sort((a, b) => {
      if (sortBy === 'priority') return (pRank[a.priority] ?? 9) - (pRank[b.priority] ?? 9);
      return new Date(a.deadline || 0) - new Date(b.deadline || 0);
    });
    return list;
  }, [tasks, search, statusFilter, priorityFilter, sortBy]);

  const handleDropOnColumn = (columnId) => {
    setDragOverCol(null);
    if (!draggedTaskId) return;
    const task = tasks.find((t) => String(t.id) === String(draggedTaskId));
    setDraggedTaskId(null);
    if (!task || task.status === columnId) return;
    updateTask(task.id, {
      status: columnId,
      ...(columnId === 'completed' ? { progress: 100 } : {})
    });
  };

  if (loading) return <LoadingState label="Loading tasks workspace..." />;

  const priorityTone = (p) => (p === 'critical' || p === 'high' ? 'danger' : p === 'medium' ? 'warning' : 'neutral');
  const getAssigneeLabel = (t) =>
    !t.assignedTo
      ? 'Unassigned'
      : employeeNames[String(t.assignedTo)] || (String(t.assignedTo) === String(user?.id) ? user?.name : `User ${t.assignedTo}`);

  return (
    <div className="space-y-5" data-testid="tasks-page">
      <PageHeader
        icon={ClipboardDocumentListIcon}
        eyebrow="Execution & Delivery"
        title="Tasks"
        subtitle={`${tasks.length} total task(s) tracked across your scope`}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Link to="/priority-queue" className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs">
              Priority Queue
            </Link>
            {canAssign && (
              <>
                <button
                  type="button"
                  onClick={() => setShowBreakdown(true)}
                  className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1"
                >
                  <SparklesIcon className="w-3.5 h-3.5 text-[#e8cf88]" /> AI Breakdown
                </button>
                <button
                  type="button"
                  onClick={runDelayRiskAnalysis}
                  disabled={analyzing}
                  className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1"
                >
                  <BoltIcon className="w-3.5 h-3.5" />
                  {analyzing ? 'Scanning...' : 'Risk Scan'}
                </button>
                <button
                  type="button"
                  data-testid="assign-task-btn"
                  onClick={() => setShowAssign(true)}
                  className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
                >
                  <PlusIcon className="w-3.5 h-3.5" /> Assign Task
                </button>
              </>
            )}
          </div>
        }
      />

      <ErrorBanner message={error} onRetry={fetchTasks} />

      {analysisMsg && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-300">
          {analysisMsg}
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <OpsTabs
          activeTab={viewMode}
          onChange={setViewMode}
          layoutGroup="tasks-view-tabs"
          tabs={[
            { id: 'kanban', label: 'Kanban Board' },
            { id: 'table', label: 'Table View' }
          ]}
        />

        <div className="flex items-center gap-2 flex-1 sm:max-w-md">
          <div className="relative flex-1">
            <MagnifyingGlassIcon className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tasks or projects..."
              aria-label="Filter tasks"
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm ops-input"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowFilters((p) => !p)}
            className="ops-btn-secondary px-3 py-2 rounded-lg text-xs flex items-center gap-1.5"
          >
            <FunnelIcon className="w-3.5 h-3.5" /> Filters
          </button>
        </div>
      </div>

      <AnimatePresence>
        {showFilters && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="overflow-hidden flex flex-wrap gap-2"
          >
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status" className="px-3 py-1.5 text-xs ops-input">
              <option value="all">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="in-progress">In Progress</option>
              <option value="in-review">In Review</option>
              <option value="blocked">Blocked</option>
              <option value="overdue">Overdue</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} aria-label="Filter by priority" className="px-3 py-1.5 text-xs ops-input">
              <option value="all">All Priorities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} aria-label="Sort tasks" className="px-3 py-1.5 text-xs ops-input">
              <option value="deadline">Sort: Deadline</option>
              <option value="priority">Sort: Priority</option>
            </select>
          </motion.div>
        )}
      </AnimatePresence>

      {filteredTasks.length === 0 ? (
        <EmptyState icon={ClipboardDocumentListIcon} title="No matching tasks" description="Adjust your filters or assign a new task." />
      ) : viewMode === 'kanban' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-start">
          {KANBAN_COLUMNS.map((col) => {
            const colTasks = filteredTasks.filter((t) => col.statuses.includes(t.status));
            const isOver = dragOverCol === col.id;
            return (
              <div
                key={col.id}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragOverCol !== col.id) setDragOverCol(col.id);
                }}
                onDragLeave={() => setDragOverCol(null)}
                onDrop={() => handleDropOnColumn(col.id)}
                className={`rounded-xl border p-3.5 min-h-[320px] transition-colors space-y-3 ${
                  isOver ? 'border-[color:var(--border-strong)] bg-[color:var(--gold-soft)]' : 'app-border inset-bg'
                }`}
              >
                <div className="flex items-center justify-between px-1">
                  <div className="flex items-center gap-2">
                    <StatusPill label={col.label} tone={col.tone} />
                  </div>
                  <span className="text-xs font-semibold text-muted kpi-number">{colTasks.length}</span>
                </div>

                {colTasks.length === 0 ? (
                  <div className="py-10 text-center text-xs text-muted border border-dashed app-border rounded-xl">
                    Drag a task here to mark {col.label.toLowerCase()}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {colTasks.map((task) => {
                      const assignee = getAssigneeLabel(task);
                      const pct = task.status === 'completed' ? 100 : Number(task.progress || 0);
                      const isExpanded = expandedCardId === task.id;
                      const isOverdue = task.status !== 'completed' && task.deadline && new Date(task.deadline).getTime() < Date.now();
                      return (
                        <div
                          key={task.id}
                          draggable
                          onDragStart={() => setDraggedTaskId(task.id)}
                          onDragEnd={() => {
                            setDraggedTaskId(null);
                            setDragOverCol(null);
                          }}
                          className="cursor-grab active:cursor-grabbing"
                        >
                          <SpotlightCard testId={`kanban-card-${task.id}`} className="p-3.5 space-y-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => setSelectedTask(task)}
                                className="text-left text-xs sm:text-sm font-semibold text-primary hover:text-[#e8cf88] transition-colors leading-snug"
                              >
                                {task.title}
                              </button>
                              <StatusPill label={task.priority} tone={priorityTone(task.priority)} />
                            </div>

                            <div className="flex items-center justify-between text-[11px] text-muted">
                              <span className="truncate">{task.projectName || 'General'}</span>
                              <button
                                type="button"
                                onClick={() => setExpandedCardId(isExpanded ? null : task.id)}
                                aria-label="Toggle task description"
                                className="p-0.5 text-muted hover:text-primary"
                              >
                                <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                              </button>
                            </div>

                            <AnimatePresence>
                              {isExpanded && (
                                <motion.p
                                  initial={{ opacity: 0, height: 0 }}
                                  animate={{ opacity: 1, height: 'auto' }}
                                  exit={{ opacity: 0, height: 0 }}
                                  className="text-xs text-secondary leading-relaxed overflow-hidden"
                                >
                                  {task.description}
                                </motion.p>
                              )}
                            </AnimatePresence>

                            {/* Animated Progress Bar */}
                            <div className="space-y-1">
                              <div className="h-1.5 rounded-full track-bg overflow-hidden">
                                <motion.div
                                  initial={{ width: 0 }}
                                  animate={{ width: `${pct}%` }}
                                  transition={{ duration: MOTION_DURATION.chart, ease: MOTION_EASE }}
                                  className="h-full bg-gradient-to-r from-[#e8cf88] to-[#a88224] rounded-full"
                                />
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1 border-t app-border text-[11px]">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="w-5 h-5 rounded-full muted-bg border app-border flex items-center justify-center text-[10px] font-semibold text-[#e8cf88] flex-shrink-0">
                                  {assignee?.charAt(0)?.toUpperCase() || 'U'}
                                </span>
                                <span className="text-secondary truncate">{assignee}</span>
                              </div>
                              <span className={`inline-flex items-center gap-1 whitespace-nowrap kpi-number ${isOverdue ? 'text-rose-400 font-medium' : 'text-muted'}`}>
                                <ClockIcon className="w-3 h-3" />
                                {new Date(task.deadline).toLocaleDateString()}
                              </span>
                            </div>
                          </SpotlightCard>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <SectionCard>
          <div className="overflow-x-auto w-full">
            <table className="w-full min-w-[680px] text-left">
              <thead>
                <tr className="border-b app-border text-[11px] font-medium text-muted">
                  <th className="px-4 py-3">Task</th>
                  <th className="px-3 py-3">Priority</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3">Progress</th>
                  <th className="px-3 py-3 whitespace-nowrap">Deadline</th>
                  <th className="px-4 py-3 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y app-border text-xs sm:text-sm">
                {filteredTasks.map((task) => (
                  <tr
                    key={task.id}
                    data-testid={`task-row-${task.id}`}
                    onClick={() => setSelectedTask(task)}
                    className="hover-surface cursor-pointer transition-colors"
                  >
                    <td className="px-5 py-3.5 max-w-sm">
                      <p className="font-medium text-primary truncate">{task.title}</p>
                      <p className="text-[11px] text-muted mt-0.5 truncate">
                        {task.projectName || 'General'} · {getAssigneeLabel(task)}
                        {task.delayRisk && task.delayRisk !== 'none' ? ` · ${task.delayRisk} risk` : ''}
                      </p>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <StatusPill label={task.priority} tone={priorityTone(task.priority)} />
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      {task.status !== 'completed' ? (
                        <select
                          data-testid={`task-status-select-${task.id}`}
                          aria-label={`Status for ${task.title}`}
                          className="px-2.5 py-1 ops-input text-xs"
                          value={task.status}
                          onChange={(e) =>
                            updateTask(task.id, {
                              status: e.target.value,
                              ...(e.target.value === 'completed' ? { progress: 100 } : {})
                            })
                          }
                        >
                          <option value="pending">Pending</option>
                          <option value="in-progress">In Progress</option>
                          <option value="in-review">In Review</option>
                          <option value="blocked">Blocked</option>
                          <option value="overdue">Overdue</option>
                          <option value="completed">Completed</option>
                        </select>
                      ) : (
                        <StatusPill label="completed" tone="success" />
                      )}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <div className="flex items-center gap-2 w-24">
                        <div className="flex-1 h-1.5 rounded-full muted-bg overflow-hidden">
                          <motion.div
                            initial={{ width: 0 }}
                            animate={{ width: `${task.status === 'completed' ? 100 : Number(task.progress || 0)}%` }}
                            transition={{ duration: MOTION_DURATION.chart, ease: MOTION_EASE }}
                            className="h-full bg-gradient-to-r from-[#e8cf88] to-[#a88224] rounded-full"
                          />
                        </div>
                        <span className="text-[11px] text-muted kpi-number">
                          {task.status === 'completed' ? 100 : Number(task.progress || 0)}%
                        </span>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-xs text-secondary kpi-number">
                      {new Date(task.deadline).toLocaleDateString()}
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-2">
                        <button type="button" onClick={() => setSelectedTask(task)} className="text-xs text-secondary hover:text-primary">
                          Details
                        </button>
                        {canAssign && (
                          <button
                            type="button"
                            data-testid={`delete-task-${task.id}`}
                            aria-label={`Delete ${task.title}`}
                            onClick={() => deleteTask(task.id)}
                            className="p-1.5 text-muted hover:text-rose-400 rounded-md"
                          >
                            <TrashIcon className="w-4 h-4" />
                          </button>
                        )}
                      </div>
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
        subtitle={selectedTask ? `${selectedTask.projectName || 'General Operations'} · Task #${selectedTask.id}` : ''}
      >
        {selectedTask && (
          <div className="space-y-5 text-xs sm:text-sm">
            <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl muted-bg border app-border text-xs">
              <div><p className="text-muted">Priority</p><p className="font-medium text-primary mt-0.5 capitalize">{selectedTask.priority}</p></div>
              <div><p className="text-muted">Status</p><p className="font-medium text-primary mt-0.5 capitalize">{selectedTask.status}</p></div>
              <div><p className="text-muted">Deadline</p><p className="font-medium text-primary mt-0.5">{new Date(selectedTask.deadline).toLocaleDateString()}</p></div>
              <div><p className="text-muted">Assignee</p><p className="font-medium text-primary mt-0.5">{getAssigneeLabel(selectedTask)}</p></div>
            </div>

            <div>
              <h4 className="text-xs font-medium text-muted mb-1">Description</h4>
              <p className="text-secondary leading-relaxed">{selectedTask.description}</p>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-muted">Progress</span>
                <span className="font-medium text-primary kpi-number">{selectedTask.progress || 0}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                step="10"
                value={selectedTask.progress || 0}
                onChange={(e) => updateTask(selectedTask.id, { progress: Number(e.target.value) })}
                className="w-full accent-[#d4af37]"
              />
            </div>

            {selectedTask.delayRisk && selectedTask.delayRisk !== 'none' && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs">
                <p className="font-medium text-amber-300">AI Delay Risk: {selectedTask.delayRisk}</p>
              </div>
            )}

            {canAssign && (
              <div className="pt-4 border-t app-border flex justify-end">
                <button
                  type="button"
                  onClick={() => deleteTask(selectedTask.id)}
                  className="px-3.5 py-2 rounded-lg text-xs bg-rose-500/10 border border-rose-500/20 text-rose-400 hover:bg-rose-500/20"
                >
                  Delete Task
                </button>
              </div>
            )}
          </div>
        )}
      </OpsDrawer>

      {showAssign && (
        <AssignTaskModal
          onClose={() => setShowAssign(false)}
          onSuccess={() => {
            setShowAssign(false);
            fetchTasks();
          }}
        />
      )}

      {showBreakdown && (
        <TaskBreakdownModal
          onClose={() => setShowBreakdown(false)}
          onCreated={() => {
            setShowBreakdown(false);
            fetchTasks();
          }}
        />
      )}
    </div>
  );
};

const AssignTaskModal = ({ onClose, onSuccess }) => {
  const [form, setForm] = useState({
    title: '',
    description: '',
    assignedTo: '',
    priority: 'medium',
    deadline: '',
    estimatedHours: '',
  });
  const [employees, setEmployees] = useState([]);
  const [aiAdvice, setAiAdvice] = useState(null);
  const [advising, setAdvising] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/employees').then((r) => setEmployees(r.data.data.employees || [])).catch(() => {});
  }, []);

  const fetchAIRecommendation = async () => {
    setAdvising(true);
    setError('');
    try {
      const res = await api.post('/ai/tasks/recommend-assignee', {
        title: form.title,
        description: form.description
      });
      const advice = res.data?.data;
      setAiAdvice(advice);
      if (advice?.recommendedAssignee && !form.assignedTo) {
        setForm((prev) => ({ ...prev, assignedTo: String(advice.recommendedAssignee.userId) }));
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to compute assignment recommendation.');
    } finally {
      setAdvising(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const payload = {
        title: form.title,
        description: form.description,
        assignedTo: form.assignedTo,
        priority: form.priority,
        deadline: new Date(form.deadline).toISOString(),
      };
      if (form.estimatedHours) payload.estimatedHours = Number(form.estimatedHours);
      await api.post('/tasks', payload);
      onSuccess();
    } catch (err) {
      setError(err.response?.data?.errors?.[0]?.msg || err.response?.data?.message || 'Failed to assign task');
    } finally {
      setLoading(false);
    }
  };

  return (
    <OpsModal onClose={onClose} title="Assign New Task" testId="assign-task-modal">
      {error && <div className="mb-3 p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-lg text-xs text-rose-300">{error}</div>}
      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Title</label>
          <input data-testid="task-title" type="text" required className="w-full px-3 py-2 text-sm ops-input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Description</label>
          <textarea data-testid="task-description" rows="2" required className="w-full px-3 py-2 text-sm ops-input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </div>
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block text-xs font-medium text-secondary">Assignee</label>
            <button type="button" onClick={fetchAIRecommendation} disabled={advising} className="text-[11px] text-[#e8cf88] hover:underline">
              {advising ? 'Analyzing...' : 'AI Recommend'}
            </button>
          </div>
          <select data-testid="task-assignee" required className="w-full px-3 py-2 text-sm ops-input" value={form.assignedTo} onChange={(e) => setForm({ ...form, assignedTo: e.target.value })}>
            <option value="">Select employee...</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.userId}>{emp.name} — {emp.position}</option>
            ))}
          </select>
          {aiAdvice?.recommendedAssignee && (
            <div className="mt-2 p-2.5 rounded-lg muted-bg border app-border text-[11px] space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-medium text-primary">Suggested: {aiAdvice.recommendedAssignee.name}</span>
                <button type="button" onClick={() => setForm((p) => ({ ...p, assignedTo: String(aiAdvice.recommendedAssignee.userId) }))} className="text-[#e8cf88] hover:underline">
                  Apply
                </button>
              </div>
              <p className="text-muted">{aiAdvice.recommendedAssignee.reasons[0]}</p>
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Priority</label>
            <select data-testid="task-priority" className="w-full px-3 py-2 text-sm ops-input" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="critical">Critical</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Deadline</label>
            <input data-testid="task-deadline" type="date" required className="w-full px-3 py-2 text-sm ops-input" value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Estimated Hours (optional)</label>
          <input data-testid="task-hours" type="number" min="0" className="w-full px-3 py-2 text-sm ops-input" value={form.estimatedHours} onChange={(e) => setForm({ ...form, estimatedHours: e.target.value })} />
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2 rounded-lg text-xs ops-btn-secondary">Cancel</button>
          <button type="submit" disabled={loading} data-testid="submit-assign-task" className="flex-1 py-2 rounded-lg text-xs ops-btn-primary">
            {loading ? 'Saving...' : 'Create Task'}
          </button>
        </div>
      </form>
    </OpsModal>
  );
};

const TaskBreakdownModal = ({ onClose, onCreated }) => {
  const [form, setForm] = useState({ title: '', description: '', deadline: '', estimatedHours: 16, priority: 'medium', assignedTo: '' });
  const [plan, setPlan] = useState(null);
  const [generating, setGenerating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const handleGenerate = async (e) => {
    e.preventDefault();
    setGenerating(true);
    setError('');
    try {
      const res = await api.post('/ai/tasks/breakdown', {
        title: form.title,
        description: form.description,
        deadline: form.deadline,
        estimatedHours: Number(form.estimatedHours) || 16,
        priority: form.priority
      });
      const data = res.data?.data;
      setPlan(data);
      if (data?.availableEmployees?.length && !form.assignedTo) {
        setForm((prev) => ({ ...prev, assignedTo: String(data.availableEmployees[0].userId) }));
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to generate task breakdown.');
    } finally {
      setGenerating(false);
    }
  };

  const handleCreateAll = async () => {
    if (!plan?.subtasks?.length || !form.assignedTo) {
      setError('Select an assignee before creating subtasks.');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const createdIds = [];
      for (const st of plan.subtasks) {
        const deps = st.dependsOnStep && createdIds[st.dependsOnStep - 1] ? [createdIds[st.dependsOnStep - 1]] : [];
        const res = await api.post('/tasks', {
          title: st.title,
          description: st.description,
          projectName: form.title,
          assignedTo: form.assignedTo,
          priority: form.priority,
          deadline: new Date(`${st.suggestedDeadline}T17:00:00.000Z`).toISOString(),
          estimatedHours: st.estimatedHours,
          dependencies: deps
        });
        if (res.data?.data?.task?.id) createdIds.push(res.data.data.task.id);
      }
      onCreated();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to save generated subtasks.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <OpsModal onClose={onClose} title="AI Task Breakdown" subtitle="Divide a large task into sequenced subtasks" wide>
      {error && <div className="mb-3 p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs text-rose-300">{error}</div>}
      <form onSubmit={handleGenerate} className="space-y-3">
        <input type="text" required placeholder="Task or initiative title..." value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className="w-full px-3 py-2 text-sm ops-input" />
        <textarea rows="2" placeholder="Context or acceptance criteria..." value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="w-full px-3 py-2 text-sm ops-input" />
        <div className="grid grid-cols-3 gap-2">
          <input type="date" value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} className="px-3 py-2 text-xs ops-input" />
          <input type="number" min="4" value={form.estimatedHours} onChange={(e) => setForm({ ...form, estimatedHours: e.target.value })} className="px-3 py-2 text-xs ops-input" />
          <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} className="px-3 py-2 text-xs ops-input">
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </div>
        <button type="submit" disabled={generating || !form.title.trim()} className="ops-btn-primary px-4 py-2 rounded-lg text-xs">
          {generating ? 'Generating...' : 'Generate Subtasks'}
        </button>
      </form>

      {plan && (
        <div className="mt-4 pt-4 border-t app-border space-y-3">
          <div className="divide-y app-border rounded-lg border app-border">
            {plan.subtasks.map((st) => (
              <div key={st.step} className="px-3.5 py-2.5 text-xs flex items-center justify-between gap-2">
                <div>
                  <p className="font-medium text-primary">{st.step}. {st.title}</p>
                  <p className="text-[11px] text-muted">{st.suggestedRole} · Due {st.suggestedDeadline}</p>
                </div>
                <span className="text-[11px] text-muted kpi-number">{st.estimatedHours}h</span>
              </div>
            ))}
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <select value={form.assignedTo} onChange={(e) => setForm({ ...form, assignedTo: e.target.value })} className="flex-1 px-3 py-2 text-xs ops-input">
              <option value="">Select assignee...</option>
              {(plan.availableEmployees || []).map((e) => (
                <option key={e.userId} value={e.userId}>{e.name} — {e.department}</option>
              ))}
            </select>
            <button type="button" onClick={handleCreateAll} disabled={creating} className="ops-btn-primary px-4 py-2 rounded-lg text-xs">
              {creating ? 'Creating...' : `Create ${plan.subtasks.length} Subtasks`}
            </button>
          </div>
        </div>
      )}
    </OpsModal>
  );
};

export default Tasks;
