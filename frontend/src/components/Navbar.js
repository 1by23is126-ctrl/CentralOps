import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useAIAssistant } from '../context/AIAssistantContext';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import api from '../services/api';
import BrandLogo from './BrandLogo';
import { motion, AnimatePresence } from 'framer-motion';
import {
  MagnifyingGlassIcon,
  BellIcon,
  PlusIcon,
  ArrowRightOnRectangleIcon,
  UserCircleIcon,
  Cog6ToothIcon,
  CheckIcon,
  TrashIcon,
  SparklesIcon,
  ExclamationCircleIcon,
  InformationCircleIcon,
  CheckCircleIcon,
  SunIcon,
  MoonIcon,
  Bars3Icon,
  ArrowRightIcon,
  XMarkIcon,
  ArrowPathIcon,
  BellAlertIcon,
  ExclamationTriangleIcon,
  MegaphoneIcon,
  DocumentArrowDownIcon,
  UserGroupIcon,
  ChartBarIcon,
} from '@heroicons/react/24/outline';

const POLL_INTERVAL = 30000;

const dropdownMotion = {
  initial: { opacity: 0, y: -6, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: -6, scale: 0.97 },
  transition: { duration: 0.18, ease: [0.22, 1, 0.36, 1] },
};

const SEARCH_DESTINATIONS = [
  { label: 'Operations Dashboard', path: '/dashboard', keywords: 'dashboard overview metrics kpi home', roles: ['admin', 'manager', 'employee'] },
  { label: 'CentralOps AI Assistant', path: '/ai-assistant', keywords: 'ai copilot assistant insights risk brief scan', roles: ['admin', 'manager', 'employee'] },
  { label: 'AI Priority Queue', path: '/priority-queue', keywords: 'priority queue urgent deadlines blockers', roles: ['admin', 'manager', 'employee'] },
  { label: 'Analytics & BI', path: '/analytics', keywords: 'analytics business intelligence reports trends', roles: ['admin', 'manager', 'employee'] },
  { label: 'Tasks Management', path: '/tasks', keywords: 'tasks deadlines delay risk assign status', roles: ['admin', 'manager', 'employee'] },
  { label: 'Meetings Schedule', path: '/meetings', keywords: 'meetings calendar schedule sync', roles: ['admin', 'manager', 'employee'] },
  { label: 'Teams & Capacity', path: '/teams', keywords: 'teams members capacity lead', roles: ['admin', 'manager', 'employee'] },
  { label: 'Employee Directory', path: '/employees', keywords: 'employees workforce directory staff', roles: ['admin', 'manager'] },
  { label: 'Interview Pipeline', path: '/interviews', keywords: 'interviews candidates hiring score', roles: ['admin', 'manager'] },
  { label: 'Compliance & Policies', path: '/compliance', keywords: 'compliance policies acknowledgment rules', roles: ['admin', 'manager', 'employee'] },
  { label: 'Notifications & Alerts Center', path: '/alerts', keywords: 'alerts notifications incidents warnings', roles: ['admin', 'manager', 'employee'] },
  { label: 'Audit Logs', path: '/audit-logs', keywords: 'audit logs security history events', roles: ['admin'] },
  { label: 'Profile & Security', path: '/profile', keywords: 'profile password bio account', roles: ['admin', 'manager', 'employee'] },
  { label: 'Workspace Settings', path: '/settings', keywords: 'settings theme preferences export', roles: ['admin', 'manager', 'employee'] },
];

const Navbar = ({ onMenuClick }) => {
  const { user, logout } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const { openAssistantWithPrompt } = useAIAssistant();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [commandResults, setCommandResults] = useState(null);
  const [commandLoading, setCommandLoading] = useState(false);
  const [showQuickActions, setShowQuickActions] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showNotifs, setShowNotifs] = useState(false);
  const [showActionModal, setShowActionModal] = useState(false);
  const [actionContext, setActionContext] = useState(null);
  const [submittingAction, setSubmittingAction] = useState(false);
  const [busyActionId, setBusyActionId] = useState(null);
  const [actionError, setActionError] = useState('');
  const [actionFeedback, setActionFeedback] = useState(null);
  const [actionForm, setActionForm] = useState({ title: '', message: '', severity: 'medium', department: 'all' });
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const pollRef = useRef(null);
  const searchInputRef = useRef(null);
  const submittingActionRef = useRef(false);
  const busyActionRef = useRef(null);
  const feedbackTimerRef = useRef(null);

  const fetchNotifications = useCallback(async () => {
    try {
      const [listRes, countRes] = await Promise.all([
        api.get('/notifications'),
        api.get('/notifications/unread-count'),
      ]);
      setNotifications(listRes.data.data.notifications || []);
      setUnreadCount(countRes.data.data.count || 0);
    } catch {
      // Keep previous notifications on transient failure
    }
  }, []);

  useEffect(() => {
    fetchNotifications();
    pollRef.current = setInterval(fetchNotifications, POLL_INTERVAL);
    return () => clearInterval(pollRef.current);
  }, [fetchNotifications]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowQuickActions(false);
        setShowNotifs(false);
        setShowProfileMenu(false);
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        setShowQuickActions(false);
        setShowNotifs(false);
        setShowProfileMenu(false);
        setSearchFocused(false);
        if (showActionModal && !submittingActionRef.current) {
          setShowActionModal(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showActionModal]);

  useEffect(() => () => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
  }, []);

  const searchMatches = useMemo(() => {
    const allowed = SEARCH_DESTINATIONS.filter((d) => d.roles.includes(user?.role));
    const q = searchQuery.trim().toLowerCase();
    if (!q) return allowed.slice(0, 5);
    return allowed.filter(
      (d) => d.label.toLowerCase().includes(q) || d.keywords.includes(q)
    );
  }, [searchQuery, user?.role]);

  useEffect(() => {
    if (!searchFocused) return undefined;
    const q = searchQuery.trim();
    if (!q) {
      setCommandResults(null);
      return undefined;
    }
    const timer = setTimeout(async () => {
      setCommandLoading(true);
      try {
        const res = await api.get('/ai/command-search', { params: { q } });
        setCommandResults(res.data?.data || null);
      } catch {
        setCommandResults(null);
      } finally {
        setCommandLoading(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery, searchFocused]);

  const handleSearchKeyDown = (e) => {
    if (e.key === 'Escape') {
      setSearchFocused(false);
      searchInputRef.current?.blur();
      return;
    }
    if (e.key === 'Enter' && searchQuery.trim()) {
      e.preventDefault();
      const q = searchQuery.trim();
      setSearchFocused(false);
      setSearchQuery('');
      openAssistantWithPrompt(q, { openDrawer: location.pathname !== '/ai-assistant' });
    }
  };

  const navigateFromSearch = (path) => {
    setSearchFocused(false);
    setSearchQuery('');
    navigate(path);
  };

  const markAsRead = async (id) => {
    try { await api.put(`/notifications/${id}/read`); fetchNotifications(); } catch {}
  };
  const markAllRead = async () => {
    try { await api.put('/notifications/mark-all-read'); fetchNotifications(); } catch {}
  };
  const deleteNotif = async (id) => {
    try { await api.delete(`/notifications/${id}`); fetchNotifications(); } catch {}
  };

  const handleLogout = () => { logout(); navigate('/login'); };

  const showFeedback = useCallback((type, message) => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    setActionFeedback({ type, message });
    feedbackTimerRef.current = setTimeout(() => setActionFeedback(null), 4500);
  }, []);

  const downloadJson = (filename, payload) => {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const openActionModal = (context) => {
    setActionContext(context);
    setActionError('');
    setActionForm({
      title: context.defaultTitle || '',
      message: '',
      severity: context.defaultSeverity || 'medium',
      department: 'all'
    });
    setShowActionModal(true);
    setShowQuickActions(false);
    setShowNotifs(false);
    setShowProfileMenu(false);
    setSearchFocused(false);
  };

  const submitActionModal = async () => {
    if (!actionContext || submittingActionRef.current) return;
    const trimmedTitle = actionForm.title.trim();
    const trimmedMessage = actionForm.message.trim();
    if (!trimmedTitle || !trimmedMessage) {
      setActionError('Please enter both a title and details before submitting.');
      return;
    }

    submittingActionRef.current = true;
    setSubmittingAction(true);
    setActionError('');
    try {
      const res = await api.post('/alerts', {
        type: actionContext.type,
        title: trimmedTitle,
        message: trimmedMessage,
        severity: actionForm.severity,
        priority: actionForm.severity,
        department: actionForm.department.trim() || 'all',
        metadata: { source: 'quick-action' }
      });
      const createdId = res.data?.data?.alert?.id || null;
      setShowActionModal(false);
      fetchNotifications();
      showFeedback('success', `${actionContext.label} created and published.`);
      navigate('/alerts', { state: { activeTab: 'alerts', createdAlertId: createdId, refreshAt: Date.now() } });
    } catch (err) {
      const msg =
        err.response?.data?.message ||
        err.response?.data?.errors?.[0]?.msg ||
        'Unable to submit operational entry';
      setActionError(msg);
    } finally {
      submittingActionRef.current = false;
      setSubmittingAction(false);
    }
  };

  const runDownloadAction = async (id, label, filenamePrefix, fetcher) => {
    if (busyActionRef.current) return;
    busyActionRef.current = id;
    setBusyActionId(id);
    try {
      const payload = await fetcher();
      if (!payload) {
        throw new Error(`No ${label.toLowerCase()} data returned by server.`);
      }
      downloadJson(`${filenamePrefix}-${Date.now()}.json`, payload);
      setShowQuickActions(false);
      showFeedback('success', `${label} exported successfully.`);
    } catch (err) {
      const msg = err.response?.data?.message || err.message || `Failed to export ${label.toLowerCase()}.`;
      showFeedback('error', msg);
    } finally {
      busyActionRef.current = null;
      setBusyActionId(null);
    }
  };

  const quickActions = [
    {
      id: 'smart-insights',
      label: 'AI Operations Copilot',
      icon: SparklesIcon,
      roles: ['admin', 'manager', 'employee'],
      action: () => {
        setShowQuickActions(false);
        navigate('/ai-assistant');
      }
    },
    {
      id: 'create-alert',
      label: 'Create Alert',
      icon: BellAlertIcon,
      roles: ['admin', 'manager'],
      action: () =>
        openActionModal({
          type: 'OPS_ALERT',
          label: 'Create Operational Alert',
          subtitle: 'Broadcast an operational alert to active workspace members.',
          defaultTitle: 'Operational Alert',
          defaultSeverity: 'medium'
        })
    },
    {
      id: 'incident-report',
      label: 'Incident Report',
      icon: ExclamationTriangleIcon,
      roles: ['admin', 'manager'],
      action: () =>
        openActionModal({
          type: 'INCIDENT_REPORT',
          label: 'File Incident Report',
          subtitle: 'Log an operational incident and notify stakeholders immediately.',
          defaultTitle: 'Incident Report',
          defaultSeverity: 'high'
        })
    },
    {
      id: 'internal-announcement',
      label: 'Announcement',
      icon: MegaphoneIcon,
      roles: ['admin', 'manager'],
      action: () =>
        openActionModal({
          type: 'INTERNAL_ANNOUNCEMENT',
          label: 'Publish Announcement',
          subtitle: 'Share an internal update across departments.',
          defaultTitle: 'Internal Announcement',
          defaultSeverity: 'low'
        })
    },
    {
      id: 'compliance-report',
      label: 'Compliance Report',
      icon: DocumentArrowDownIcon,
      isAsync: true,
      roles: ['admin', 'manager'],
      action: () =>
        runDownloadAction('compliance-report', 'Compliance Report', 'compliance-report', async () => {
          const res = await api.get('/compliance/report');
          return res.data?.data?.report;
        })
    },
    {
      id: 'team-status',
      label: 'Team Status',
      icon: UserGroupIcon,
      roles: ['admin', 'manager', 'employee'],
      action: () => {
        setShowQuickActions(false);
        navigate('/teams');
      }
    },
    {
      id: 'performance-snapshot',
      label: 'Performance Snapshot',
      icon: ChartBarIcon,
      roles: ['admin', 'manager', 'employee'],
      action: () => {
        setShowQuickActions(false);
        navigate('/dashboard', { state: { refreshAt: Date.now() } });
      }
    },
    {
      id: 'export-analytics',
      label: 'Export Analytics',
      icon: DocumentArrowDownIcon,
      isAsync: true,
      roles: ['admin', 'manager', 'employee'],
      action: () =>
        runDownloadAction('export-analytics', 'Analytics Snapshot', 'analytics-export', async () => {
          const res = await api.get('/analytics/dashboard');
          return res.data?.data?.dashboard;
        })
    }
  ];

  const filteredActions = quickActions.filter((a) => a.roles.includes(user?.role));
  const iconBtnClass = "p-2 rounded-lg border app-border text-secondary hover:text-primary hover:bg-[color:var(--bg-muted)] transition-all";

  return (
    <nav className="h-14 rail-bg backdrop-blur-md border-b app-border px-4 sm:px-6 flex items-center justify-between gap-3 relative z-30">
      <div className="flex items-center gap-2.5 flex-1 min-w-0">
        <button
          type="button"
          onClick={onMenuClick}
          aria-label="Open navigation menu"
          className="p-2 rounded-lg border app-border text-secondary hover:text-primary lg:hidden flex-shrink-0"
        >
          <Bars3Icon className="w-5 h-5" />
        </button>

        <Link
          to="/dashboard"
          aria-label="CentralOps Dashboard"
          className="lg:hidden flex items-center flex-shrink-0"
        >
          <BrandLogo variant="emblem" size="sm" className="h-8 w-8" testId="navbar-mobile-logo" />
        </Link>

        {/* Global Search & AI Quick Jump */}
        <div className="flex-1 max-w-md relative">
          <div className="relative group">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted group-focus-within:text-[#d4af37] transition-colors" />
            <input
              ref={searchInputRef}
              type="text"
              aria-label="Search modules or ask AI Copilot"
              placeholder="Search modules or ask AI... (Ctrl+K)"
              value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onChange={(e) => { setSearchQuery(e.target.value); setSearchFocused(true); }}
              onKeyDown={handleSearchKeyDown}
              className="w-full pl-9 pr-14 py-1.5 sm:py-2 ops-input text-xs sm:text-sm"
            />
            <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium text-muted muted-bg border app-border rounded absolute right-2.5 top-1/2 -translate-y-1/2">
              Ctrl+K
            </kbd>
          </div>

          <AnimatePresence>
            {searchFocused && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setSearchFocused(false)} />
                <motion.div
                  {...dropdownMotion}
                  className="absolute left-0 right-0 mt-2 surface-bg rounded-xl shadow-2xl border app-border p-2 z-20"
                >
                  {searchQuery.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        const q = searchQuery.trim();
                        setSearchFocused(false);
                        setSearchQuery('');
                        openAssistantWithPrompt(q, { openDrawer: location.pathname !== '/ai-assistant' });
                      }}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg bg-[#d4af37]/10 border border-[#d4af37]/30 text-left hover:bg-[#d4af37]/15 mb-1.5"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <SparklesIcon className="w-4 h-4 text-[#d4af37] flex-shrink-0" />
                        <span className="text-xs font-medium text-primary truncate">
                          Ask CENTRALOPS AI ASSISTANT: "{searchQuery.trim()}"
                        </span>
                      </div>
                      <ArrowRightIcon className="w-3.5 h-3.5 text-[#d4af37] flex-shrink-0" />
                    </button>
                  )}

                  <div className="space-y-2 max-h-80 overflow-y-auto">
                    {commandLoading && (
                      <p className="px-3 py-1 text-[11px] text-muted">Searching workspace records...</p>
                    )}

                    {commandResults?.employees?.length > 0 && (
                      <div>
                        <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">Employees</p>
                        {commandResults.employees.map((emp) => (
                          <button
                            key={emp.userId}
                            type="button"
                            onClick={() => navigateFromSearch(emp.route)}
                            className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg text-xs text-secondary hover:text-primary hover:bg-[color:var(--bg-muted)] text-left"
                          >
                            <span>{emp.name}</span>
                            <span className="text-[10px] text-muted">{emp.department}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {commandResults?.tasks?.length > 0 && (
                      <div>
                        <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">Tasks</p>
                        {commandResults.tasks.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => navigateFromSearch(t.route)}
                            className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg text-xs text-secondary hover:text-primary hover:bg-[color:var(--bg-muted)] text-left"
                          >
                            <span className="truncate">{t.title}</span>
                            <span className="text-[10px] text-muted ml-2">{t.status}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {commandResults?.meetings?.length > 0 && (
                      <div>
                        <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">Meetings</p>
                        {commandResults.meetings.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => navigateFromSearch(m.route)}
                            className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg text-xs text-secondary hover:text-primary hover:bg-[color:var(--bg-muted)] text-left"
                          >
                            <span className="truncate">{m.title}</span>
                            <span className="text-[10px] text-muted ml-2">{m.date}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {commandResults?.quickActions?.length > 0 && (
                      <div>
                        <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">AI Quick Actions</p>
                        {commandResults.quickActions.map((act) => (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() => {
                              setSearchFocused(false);
                              setSearchQuery('');
                              openAssistantWithPrompt(act.prompt, { openDrawer: location.pathname !== '/ai-assistant' });
                            }}
                            className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg text-xs text-[#d4af37] hover:bg-[#d4af37]/10 text-left"
                          >
                            <span>{act.label}</span>
                            <ArrowRightIcon className="w-3 h-3" />
                          </button>
                        ))}
                      </div>
                    )}

                    <div>
                      <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                        Modules & Navigation
                      </p>
                      <div className="space-y-0.5">
                        {searchMatches.length === 0 ? (
                          <p className="px-3 py-2 text-xs text-muted">No matching pages — press Enter to ask CentralOps AI.</p>
                        ) : (
                          searchMatches.map((item) => (
                            <button
                              key={item.path}
                              type="button"
                              onClick={() => navigateFromSearch(item.path)}
                              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs text-secondary hover:text-primary hover:bg-[color:var(--bg-muted)] text-left"
                            >
                              <span>{item.label}</span>
                              <span className="text-[10px] text-muted">{item.path}</span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>
        </div>
      </div>

      <div className="flex items-center gap-2">
        {/* Theme Toggle */}
        <button type="button" onClick={toggleTheme} className={iconBtnClass} aria-label="Toggle theme" title="Toggle theme">
          {isDark ? <SunIcon className="w-4 h-4" /> : <MoonIcon className="w-4 h-4" />}
        </button>

        {/* Quick Actions */}
        {filteredActions.length > 0 && (
          <div className="relative">
            <button
              type="button"
              data-testid="quick-actions-btn"
              aria-expanded={showQuickActions}
              aria-haspopup="menu"
              onClick={() => {
                setShowQuickActions((prev) => !prev);
                setShowNotifs(false);
                setShowProfileMenu(false);
                setSearchFocused(false);
              }}
              className="flex items-center gap-1.5 px-3 py-2 ops-btn-primary rounded-lg text-xs"
            >
              {busyActionId ? (
                <ArrowPathIcon className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <PlusIcon className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">Quick Actions</span>
            </button>

            <AnimatePresence>
              {showQuickActions && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => !busyActionId && setShowQuickActions(false)} />
                  <motion.div
                    {...dropdownMotion}
                    role="menu"
                    data-testid="quick-actions-menu"
                    className="absolute right-0 mt-2 w-60 surface-bg rounded-xl shadow-xl border app-border p-1.5 z-20"
                  >
                    <div className="space-y-0.5">
                      {filteredActions.map((action) => {
                        const ActionIcon = action.icon;
                        const isBusy = busyActionId === action.id;
                        return (
                          <button
                            key={action.id}
                            type="button"
                            role="menuitem"
                            data-testid={`quick-action-${action.id}`}
                            disabled={Boolean(busyActionId)}
                            onClick={() => action.action()}
                            className="w-full flex items-center justify-between gap-2 text-left px-3 py-2 text-xs text-secondary rounded-lg hover:text-primary hover:bg-[color:var(--bg-muted)] disabled:opacity-55 transition-colors"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              {ActionIcon && (
                                <ActionIcon className="w-3.5 h-3.5 text-[color:var(--gold-champagne)] flex-shrink-0" />
                              )}
                              <span className="truncate">{action.label}</span>
                            </span>
                            {isBusy && <ArrowPathIcon className="w-3.5 h-3.5 animate-spin text-[color:var(--gold-champagne)] flex-shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
        )}

        {/* Notifications */}
        <div className="relative">
          <button
            type="button"
            data-testid="notifications-bell"
            aria-label="Notifications"
            onClick={() => setShowNotifs(!showNotifs)}
            className={`${iconBtnClass} relative`}
          >
            <BellIcon className="w-4 h-4" />
            {unreadCount > 0 && (
              <span data-testid="unread-count-badge" className="absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 bg-[#d4af37] text-black text-[9px] font-bold rounded-full flex items-center justify-center">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          <AnimatePresence>
            {showNotifs && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setShowNotifs(false)} />
                <NotificationsDropdown
                  notifications={notifications}
                  unreadCount={unreadCount}
                  onMarkRead={markAsRead}
                  onMarkAllRead={markAllRead}
                  onDelete={deleteNotif}
                  onNavigate={() => { setShowNotifs(false); navigate('/alerts'); }}
                />
              </>
            )}
          </AnimatePresence>
        </div>

        {/* Profile Menu */}
        <div className="relative">
          <button
            type="button"
            data-testid="profile-menu-btn"
            aria-label="Account menu"
            onClick={() => setShowProfileMenu(!showProfileMenu)}
            className="flex items-center gap-2 pl-1 pr-2 sm:pr-3 py-1 hover:bg-[color:var(--bg-surface)] rounded-lg transition-all border border-transparent hover:border-[color:var(--border-color)]"
          >
            <div className="w-7 h-7 rounded-full avatar-navy flex items-center justify-center">
              <span className="font-semibold text-[11px]">{user?.name?.charAt(0).toUpperCase()}</span>
            </div>
            <span className="text-xs text-primary font-medium hidden md:block">{user?.name}</span>
          </button>

          <AnimatePresence>
            {showProfileMenu && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setShowProfileMenu(false)} />
                <motion.div
                  {...dropdownMotion}
                  className="absolute right-0 mt-2 w-56 surface-bg rounded-xl shadow-xl border app-border py-1.5 z-20"
                >
                  <div className="px-4 py-3 border-b app-border">
                    <p className="text-xs font-semibold text-primary">{user?.name}</p>
                    <p className="text-[11px] text-muted mt-0.5 truncate">{user?.email}</p>
                    <span className="mt-1.5 inline-flex items-center px-2 py-0.5 rounded muted-bg border app-border text-[#d4af37] text-[10px] font-medium uppercase tracking-wider">
                      {user?.role}
                    </span>
                  </div>
                  <div className="py-1">
                    <button
                      type="button"
                      data-testid="nav-profile-link"
                      onClick={() => { setShowProfileMenu(false); navigate('/profile'); }}
                      className="w-full flex items-center gap-2.5 px-4 py-2 text-xs text-secondary hover:text-primary hover:bg-[color:var(--bg-muted)] transition-all"
                    >
                      <UserCircleIcon className="w-4 h-4" />
                      Profile
                    </button>
                    <button
                      type="button"
                      onClick={() => { setShowProfileMenu(false); navigate('/settings'); }}
                      className="w-full flex items-center gap-2.5 px-4 py-2 text-xs text-secondary hover:text-primary hover:bg-[color:var(--bg-muted)] transition-all"
                    >
                      <Cog6ToothIcon className="w-4 h-4" />
                      Settings
                    </button>
                  </div>
                  <div className="border-t app-border py-1">
                    <button
                      type="button"
                      data-testid="logout-btn"
                      onClick={handleLogout}
                      className="w-full flex items-center gap-2.5 px-4 py-2 text-xs text-red-400 hover:bg-red-500/10 transition-all"
                    >
                      <ArrowRightOnRectangleIcon className="w-4 h-4" />
                      Sign Out
                    </button>
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>
        </div>
      </div>

      <AnimatePresence>
        {actionFeedback && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            role="status"
            data-testid="quick-action-feedback"
            className={`fixed top-16 right-4 sm:right-6 z-40 max-w-sm px-4 py-2.5 rounded-xl border shadow-xl flex items-center gap-2.5 text-xs font-medium ${
              actionFeedback.type === 'success'
                ? 'surface-bg border-[color:var(--tone-success-border)] text-[color:var(--tone-success-text)]'
                : 'surface-bg border-[color:var(--tone-danger-border)] text-[color:var(--tone-danger-text)]'
            }`}
          >
            {actionFeedback.type === 'success' ? (
              <CheckCircleIcon className="w-4 h-4 flex-shrink-0" />
            ) : (
              <ExclamationCircleIcon className="w-4 h-4 flex-shrink-0" />
            )}
            <span className="flex-1">{actionFeedback.message}</span>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              aria-label="Dismiss notification"
              className="p-0.5 rounded opacity-75 hover:opacity-100"
            >
              <XMarkIcon className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showActionModal && (
          <QuickActionModal
            context={actionContext}
            form={actionForm}
            setForm={setActionForm}
            error={actionError}
            onClose={() => !submittingAction && setShowActionModal(false)}
            onSubmit={submitActionModal}
            loading={submittingAction}
          />
        )}
      </AnimatePresence>
    </nav>
  );
};

const QuickActionModal = ({ context, form, setForm, error, onClose, onSubmit, loading }) => {
  const modalNode = (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={context?.label || 'Create Action'}
      data-testid="quick-action-modal"
    >
      <button
        type="button"
        className="absolute inset-0 cursor-default"
        onClick={onClose}
        aria-label="Close modal overlay"
      />
      <motion.div
        initial={{ opacity: 0, y: 10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.98 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        className="relative w-full max-w-md max-h-[90vh] luxury-card-featured rounded-2xl shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="shrink-0 px-6 pt-5 pb-4 border-b app-border flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-bold text-primary">{context?.label || 'Create Action'}</h3>
            <p className="text-xs text-secondary mt-0.5">
              {context?.subtitle || 'Fill in the details to create an operational entry.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-muted hover:text-primary hover-surface disabled:opacity-50 flex-shrink-0"
          >
            <XMarkIcon className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
          className="flex-1 min-h-0 flex flex-col"
        >
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-3.5">
            {error && (
              <div
                role="alert"
                data-testid="quick-action-error"
                className="p-2.5 rounded-lg bg-[color:var(--tone-danger-bg)] border border-[color:var(--tone-danger-border)] text-xs text-[color:var(--tone-danger-text)]"
              >
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-secondary mb-1.5" htmlFor="qa-title">
                Title
              </label>
              <input
                id="qa-title"
                data-testid="quick-action-title"
                value={form.title}
                maxLength={200}
                onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                className="w-full px-3 py-2 text-sm ops-input"
                placeholder="Title"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-secondary mb-1.5" htmlFor="qa-message">
                Details
              </label>
              <textarea
                id="qa-message"
                data-testid="quick-action-message"
                value={form.message}
                maxLength={4000}
                onChange={(e) => setForm((p) => ({ ...p, message: e.target.value }))}
                className="w-full px-3 py-2 text-sm ops-input min-h-[96px] resize-y"
                placeholder="Description / report details"
                required
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-secondary mb-1.5" htmlFor="qa-severity">
                  Severity
                </label>
                <select
                  id="qa-severity"
                  data-testid="quick-action-severity"
                  value={form.severity}
                  onChange={(e) => setForm((p) => ({ ...p, severity: e.target.value }))}
                  className="w-full px-3 py-2 text-sm ops-input"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-secondary mb-1.5" htmlFor="qa-department">
                  Department
                </label>
                <input
                  id="qa-department"
                  data-testid="quick-action-department"
                  value={form.department}
                  onChange={(e) => setForm((p) => ({ ...p, department: e.target.value }))}
                  className="w-full px-3 py-2 text-sm ops-input"
                  placeholder="Department"
                />
              </div>
            </div>
          </div>

          <div className="shrink-0 px-6 py-4 border-t app-border inset-bg flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2 text-xs rounded-lg ops-btn-secondary disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="quick-action-submit"
              disabled={loading || !form.title.trim() || !form.message.trim()}
              className="px-4 py-2 text-xs rounded-lg ops-btn-primary inline-flex items-center gap-1.5"
            >
              {loading && <ArrowPathIcon className="w-3.5 h-3.5 animate-spin" />}
              <span>{loading ? 'Submitting...' : 'Submit'}</span>
            </button>
          </div>
        </form>
      </motion.div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};

const NotificationsDropdown = ({ notifications, unreadCount, onMarkRead, onMarkAllRead, onDelete, onNavigate }) => (
  <motion.div
    {...dropdownMotion}
    data-testid="notifications-dropdown"
    className="absolute right-0 mt-2 w-80 surface-bg rounded-xl shadow-xl border app-border z-20 overflow-hidden"
  >
    <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-[#d4af37]/50 to-transparent" />
    <div className="flex items-center justify-between px-4 py-3 border-b app-border">
      <div>
        <h3 className="text-xs font-semibold text-primary">Notifications</h3>
        <p className="text-[10px] text-muted mt-0.5">{unreadCount > 0 ? `${unreadCount} unread` : 'All caught up'}</p>
      </div>
      {unreadCount > 0 && (
        <button type="button" data-testid="mark-all-read-btn" onClick={onMarkAllRead} className="text-[11px] text-[#d4af37] hover:opacity-80 font-medium transition-colors">
          Mark all read
        </button>
      )}
    </div>
    <div className="max-h-80 overflow-y-auto">
      {notifications.length === 0 ? (
        <div className="p-6 text-center">
          <SparklesIcon className="w-8 h-8 text-muted mx-auto mb-2" />
          <p className="text-xs text-muted">No notifications yet</p>
        </div>
      ) : (
        notifications.slice(0, 10).map((n) => (
          <NotificationItem key={n.id} notif={n} onMarkRead={onMarkRead} onDelete={onDelete} />
        ))
      )}
    </div>
    <div className="border-t app-border p-2">
      <button type="button" onClick={onNavigate} className="w-full text-center py-2 text-[11px] font-medium text-[#d4af37] hover:bg-[#d4af37]/8 rounded-lg transition-colors">
        View all in Alerts Center
      </button>
    </div>
  </motion.div>
);

const typeIcon = { info: InformationCircleIcon, success: CheckCircleIcon, warning: ExclamationCircleIcon, error: ExclamationCircleIcon };
const typeColor = { info: 'text-blue-400', success: 'text-green-400', warning: 'text-orange-400', error: 'text-red-400' };

const NotificationItem = ({ notif, onMarkRead, onDelete }) => {
  const Icon = typeIcon[notif.type] || InformationCircleIcon;
  const color = typeColor[notif.type] || 'text-muted';
  return (
    <div
      data-testid={`notif-${notif.id}`}
      className={`group p-3 border-b app-border last:border-b-0 transition-all ${notif.read ? 'opacity-60' : 'bg-[#d4af37]/4'} hover:bg-[color:var(--bg-muted)]`}
    >
      <div className="flex items-start gap-2.5">
        <Icon className={`w-4 h-4 flex-shrink-0 mt-0.5 ${color}`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-0.5">
            <p className="text-xs font-medium text-primary truncate">{notif.title}</p>
            {!notif.read && <span className="w-1.5 h-1.5 rounded-full bg-[#d4af37] flex-shrink-0" />}
          </div>
          <p className="text-[11px] text-muted line-clamp-2">{notif.message}</p>
          <p className="text-[10px] text-muted/70 mt-1">{new Date(notif.createdAt).toLocaleString()}</p>
        </div>
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {!notif.read && (
            <button type="button" data-testid={`mark-read-${notif.id}`} onClick={() => onMarkRead(notif.id)} className="p-1 text-muted hover:text-[#d4af37] rounded transition-colors" title="Mark as read">
              <CheckIcon className="w-3 h-3" />
            </button>
          )}
          <button type="button" data-testid={`delete-notif-${notif.id}`} onClick={() => onDelete(notif.id)} className="p-1 text-muted hover:text-red-400 rounded transition-colors" title="Delete">
            <TrashIcon className="w-3 h-3" />
          </button>
        </div>
      </div>
    </div>
  );
};

export default Navbar;
