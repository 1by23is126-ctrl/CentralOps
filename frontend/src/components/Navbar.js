import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useAIAssistant } from '../context/AIAssistantContext';
import { useNotifications } from '../context/NotificationContext';
import useDismissiblePopover from '../hooks/useDismissiblePopover';
import { dropdownVariants } from '../lib/motion';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import api from '../services/api';
import BrandLogo from './BrandLogo';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Menu,
  Search,
  Sun,
  Moon,
  Plus,
  BellRing,
  CalendarDays,
  ListChecks,
  Megaphone,
  Clock,
  ShieldAlert,
  Check,
  Trash2,
  ArrowUpRight
} from 'lucide-react';
import {
  ArrowRightOnRectangleIcon,
  UserCircleIcon,
  Cog6ToothIcon,
  SparklesIcon,
  ExclamationCircleIcon,
  CheckCircleIcon,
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

const dropdownMotion = {
  variants: dropdownVariants,
  initial: 'initial',
  animate: 'animate',
  exit: 'exit',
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
  const [activePopover, setActivePopover] = useState(null); // null | 'quickActions' | 'notifications' | 'profile'
  const [showActionModal, setShowActionModal] = useState(false);
  const [actionContext, setActionContext] = useState(null);
  const [submittingAction, setSubmittingAction] = useState(false);
  const [busyActionId, setBusyActionId] = useState(null);
  const [actionError, setActionError] = useState('');
  const [actionFeedback, setActionFeedback] = useState(null);
  const [actionForm, setActionForm] = useState({ title: '', message: '', severity: 'medium', department: 'all' });
  const {
    notifications,
    unreadCount,
    connected: realtimeConnected,
    refreshNotifications: fetchNotifications,
    markAsRead,
    markAllAsRead: markAllRead,
    deleteNotification: deleteNotif
  } = useNotifications();
  const searchInputRef = useRef(null);
  const quickActionsTriggerRef = useRef(null);
  const quickActionsPopoverRef = useRef(null);
  const notifsTriggerRef = useRef(null);
  const notifsPopoverRef = useRef(null);
  const profileTriggerRef = useRef(null);
  const profilePopoverRef = useRef(null);
  const submittingActionRef = useRef(false);
  const busyActionRef = useRef(null);
  const feedbackTimerRef = useRef(null);

  const closeActivePopover = useCallback(() => {
    setActivePopover(null);
  }, []);

  const activeTriggerRef =
    activePopover === 'quickActions'
      ? quickActionsTriggerRef
      : activePopover === 'notifications'
      ? notifsTriggerRef
      : activePopover === 'profile'
      ? profileTriggerRef
      : null;

  const activePopoverRef =
    activePopover === 'quickActions'
      ? quickActionsPopoverRef
      : activePopover === 'notifications'
      ? notifsPopoverRef
      : activePopover === 'profile'
      ? profilePopoverRef
      : null;

  useDismissiblePopover({
    isOpen: Boolean(activePopover),
    onClose: closeActivePopover,
    popoverRef: activePopoverRef,
    triggerRef: activeTriggerRef
  });

  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActivePopover(null);
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        setActivePopover(null);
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
    setActivePopover(null);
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
      setActivePopover(null);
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
        setActivePopover(null);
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
        setActivePopover(null);
        navigate('/teams');
      }
    },
    {
      id: 'performance-snapshot',
      label: 'Performance Snapshot',
      icon: ChartBarIcon,
      roles: ['admin', 'manager', 'employee'],
      action: () => {
        setActivePopover(null);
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
  const iconBtnClass = "w-8 h-8 glass-icon-btn";

  return (
    <nav className="h-14 lg:mx-3 lg:mt-3 lg:rounded-2xl liquid-glass-surface px-4 sm:px-5 flex items-center justify-between gap-3 relative z-30">
      <div className="flex items-center gap-2.5 flex-1 min-w-0">
        <button
          type="button"
          onClick={onMenuClick}
          aria-label="Open navigation menu"
          className="p-2 rounded-full liquid-glass-pill text-secondary hover:text-primary lg:hidden flex-shrink-0"
        >
          <Menu className="w-[18px] h-[18px]" strokeWidth={1.75} />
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
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[15px] h-[15px] text-muted group-focus-within:text-primary transition-colors" strokeWidth={1.75} />
            <input
              ref={searchInputRef}
              type="text"
              aria-label="Search modules or ask AI Copilot"
              placeholder="Search modules or ask AI... (Ctrl+K)"
              value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onChange={(e) => { setSearchQuery(e.target.value); setSearchFocused(true); }}
              onKeyDown={handleSearchKeyDown}
              className="w-full pl-9 pr-14 py-1.5 sm:py-2 ops-input !rounded-full text-xs sm:text-sm"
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
          {isDark ? <Sun className="w-[16px] h-[16px]" strokeWidth={1.75} /> : <Moon className="w-[16px] h-[16px]" strokeWidth={1.75} />}
        </button>

        {/* Quick Actions */}
        {filteredActions.length > 0 && (
          <div className="relative">
            <button
              ref={quickActionsTriggerRef}
              type="button"
              data-testid="quick-actions-btn"
              aria-expanded={activePopover === 'quickActions'}
              aria-haspopup="menu"
              onClick={() => {
                setActivePopover((prev) => (prev === 'quickActions' ? null : 'quickActions'));
                setSearchFocused(false);
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 ops-btn-primary !rounded-full text-xs"
            >
              {busyActionId ? (
                <ArrowPathIcon className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" strokeWidth={2} />
              )}
              <span className="hidden sm:inline">Quick Actions</span>
            </button>

            <AnimatePresence>
              {activePopover === 'quickActions' && (
                <motion.div
                  ref={quickActionsPopoverRef}
                  {...dropdownMotion}
                  role="menu"
                  data-testid="quick-actions-menu"
                  className="absolute right-0 mt-2.5 w-60 liquid-glass-surface rounded-2xl shadow-2xl p-1.5 z-40"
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
                          className="w-full flex items-center justify-between gap-2 text-left px-3 py-2 text-xs text-secondary liquid-glass-pill hover:text-primary disabled:opacity-55"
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
              )}
            </AnimatePresence>
          </div>
        )}

        {/* Notifications */}
        <div className="relative">
          <button
            ref={notifsTriggerRef}
            type="button"
            data-testid="notifications-bell"
            aria-label="Notifications"
            aria-expanded={activePopover === 'notifications'}
            aria-haspopup="dialog"
            title={realtimeConnected ? 'Notifications (Live Connected)' : 'Notifications (Reconnecting...)'}
            onClick={() => {
              setActivePopover((prev) => (prev === 'notifications' ? null : 'notifications'));
              setSearchFocused(false);
            }}
            className={`${iconBtnClass} relative`}
          >
            <BellRing className="w-[16px] h-[16px]" strokeWidth={1.75} />
            {realtimeConnected && (
              <span className="absolute bottom-1 right-1 w-1.5 h-1.5 rounded-full bg-emerald-400" />
            )}
            {unreadCount > 0 && (
              <span data-testid="unread-count-badge" className="absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 bg-[#d4af37] text-black text-[9px] font-bold rounded-full flex items-center justify-center">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          <AnimatePresence>
            {activePopover === 'notifications' && (
              <NotificationsDropdown
                ref={notifsPopoverRef}
                notifications={notifications}
                unreadCount={unreadCount}
                onMarkRead={markAsRead}
                onMarkAllRead={markAllRead}
                onDelete={deleteNotif}
                onItemClick={(notif) => {
                  if (!notif.read) markAsRead(notif.id);
                  setActivePopover(null);
                  navigate(notif.actionUrl || '/alerts');
                }}
                onNavigate={() => {
                  setActivePopover(null);
                  navigate('/alerts');
                }}
              />
            )}
          </AnimatePresence>
        </div>

        {/* Profile Menu */}
        <div className="relative">
          <button
            ref={profileTriggerRef}
            type="button"
            data-testid="profile-menu-btn"
            aria-label="Account menu"
            aria-expanded={activePopover === 'profile'}
            aria-haspopup="menu"
            onClick={() => {
              setActivePopover((prev) => (prev === 'profile' ? null : 'profile'));
              setSearchFocused(false);
            }}
            className="flex items-center gap-2 pl-1 pr-2 sm:pr-3 py-1 liquid-glass-pill border border-transparent hover:border-[color:var(--glass-border)]"
          >
            <div className="w-7 h-7 rounded-full avatar-navy flex items-center justify-center">
              <span className="font-semibold text-[11px]">{user?.name?.charAt(0).toUpperCase()}</span>
            </div>
            <span className="text-xs text-primary font-medium hidden md:block">{user?.name}</span>
          </button>

          <AnimatePresence>
            {activePopover === 'profile' && (
              <motion.div
                ref={profilePopoverRef}
                {...dropdownMotion}
                role="menu"
                data-testid="profile-menu-popover"
                className="absolute right-0 mt-2.5 w-56 liquid-glass-surface rounded-2xl shadow-2xl py-1.5 z-40"
              >
                <div className="px-4 py-3 border-b border-[color:var(--glass-border-subtle)]">
                  <p className="text-xs font-semibold text-primary">{user?.name}</p>
                  <p className="text-[11px] text-muted mt-0.5 truncate">{user?.email}</p>
                  <span className="mt-1.5 inline-flex items-center px-2 py-0.5 rounded-full muted-bg border app-border text-[color:var(--gold-champagne)] text-[10px] font-medium uppercase tracking-wider">
                    {user?.role}
                  </span>
                </div>
                <div className="p-1">
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="nav-profile-link"
                    onClick={() => { setActivePopover(null); navigate('/profile'); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-secondary hover:text-primary liquid-glass-pill"
                  >
                    <UserCircleIcon className="w-4 h-4" />
                    Profile
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setActivePopover(null); navigate('/settings'); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-secondary hover:text-primary liquid-glass-pill"
                  >
                    <Cog6ToothIcon className="w-4 h-4" />
                    Settings
                  </button>
                </div>
                <div className="border-t border-[color:var(--glass-border-subtle)] p-1">
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="logout-btn"
                    onClick={() => { setActivePopover(null); handleLogout(); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-rose-400 hover:bg-rose-500/10 rounded-full transition-colors"
                  >
                    <ArrowRightOnRectangleIcon className="w-4 h-4" />
                    Sign Out
                  </button>
                </div>
              </motion.div>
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

function formatPopoverTime(iso) {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 45) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function getNotifIcon(category) {
  switch (category) {
    case 'summon':
      return BellRing;
    case 'meeting':
    case 'meeting_reminder':
      return CalendarDays;
    case 'task':
      return ListChecks;
    case 'announcement':
      return Megaphone;
    case 'reminder':
      return Clock;
    default:
      return ShieldAlert;
  }
}

const NotificationsDropdown = React.forwardRef(
  ({ notifications, unreadCount, onMarkRead, onMarkAllRead, onDelete, onItemClick, onNavigate }, ref) => (
    <motion.div
      ref={ref}
      {...dropdownMotion}
      role="dialog"
      aria-label="Notifications"
      data-testid="notifications-dropdown"
      className="absolute right-0 mt-2.5 w-[356px] sm:w-[392px] max-w-[calc(100vw-1.5rem)] liquid-glass-surface rounded-2xl shadow-2xl z-40 overflow-hidden"
    >
      <div className="h-[1px] w-full bg-gradient-to-r from-transparent via-[color:var(--gold)]/60 to-transparent" />
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-[color:var(--glass-border-subtle)]">
        <div className="flex items-center gap-2.5">
          <h3 className="text-[13px] font-semibold text-primary tracking-tight">Notifications</h3>
          <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[color:var(--glass-icon-bg)] border border-[color:var(--glass-border-subtle)] text-secondary">
            {unreadCount > 0 ? `${unreadCount} unread` : 'Caught up'}
          </span>
        </div>
        {unreadCount > 0 && (
          <button
            type="button"
            data-testid="mark-all-read-btn"
            onClick={onMarkAllRead}
            className="px-2.5 py-1 rounded-full glass-btn-ghost text-[11px] font-medium text-[color:var(--gold-champagne)] hover:text-primary"
          >
            Mark all read
          </button>
        )}
      </div>

      <div className="max-h-[340px] overflow-y-auto divide-y divide-[color:var(--glass-border-subtle)]">
        {notifications.length === 0 ? (
          <div className="py-10 px-6 text-center">
            <div className="w-9 h-9 rounded-full glass-icon-btn mx-auto mb-2.5">
              <BellRing className="w-4 h-4 text-muted" strokeWidth={1.65} />
            </div>
            <p className="text-xs font-medium text-primary">All caught up</p>
            <p className="text-[11px] text-muted mt-0.5">No recent notifications in your feed.</p>
          </div>
        ) : (
          notifications.slice(0, 10).map((n) => (
            <NotificationItem
              key={n.id}
              notif={n}
              onMarkRead={onMarkRead}
              onDelete={onDelete}
              onClick={() => onItemClick?.(n)}
            />
          ))
        )}
      </div>

      <div className="border-t border-[color:var(--glass-border-subtle)] p-2">
        <button
          type="button"
          onClick={onNavigate}
          className="w-full flex items-center justify-center gap-1.5 py-2 rounded-full glass-btn-ghost text-[11.5px] font-medium text-[color:var(--gold-champagne)] hover:text-primary"
        >
          <span>Open Notification Centre</span>
          <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.75} />
        </button>
      </div>
    </motion.div>
  )
);
NotificationsDropdown.displayName = 'NotificationsDropdown';

const NotificationItem = ({ notif, onMarkRead, onDelete, onClick }) => {
  const Icon = getNotifIcon(notif.category);
  const isUnread = !notif.read;
  const isUrgent = notif.priority === 'critical' || notif.priority === 'high' || notif.category === 'summon';

  return (
    <div
      data-testid={`notif-${notif.id}`}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick?.();
        }
      }}
      className={`group px-4 py-3 cursor-pointer transition-colors duration-150 hover:bg-[color:var(--glass-pill-hover)] focus:outline-none focus-visible:bg-[color:var(--glass-pill-hover)] ${
        isUnread ? 'bg-[color:var(--gold-soft)]/35' : 'opacity-75 hover:opacity-100'
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="w-7 h-7 rounded-full glass-icon-btn flex-shrink-0 mt-0.5">
          <Icon
            className={`w-3.5 h-3.5 ${isUrgent ? 'text-[color:var(--gold-champagne)]' : 'text-secondary'}`}
            strokeWidth={1.75}
          />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2 mb-0.5">
            <div className="flex items-center gap-1.5 min-w-0">
              {isUnread && (
                <span className="w-1.5 h-1.5 rounded-full bg-[color:var(--gold-champagne)] flex-shrink-0" />
              )}
              <p className="text-xs font-semibold text-primary truncate">{notif.title}</p>
            </div>
            <span className="text-[10.5px] text-muted flex-shrink-0">
              {formatPopoverTime(notif.createdAt)}
            </span>
          </div>
          <p className="text-[11.5px] text-secondary leading-relaxed line-clamp-2">{notif.message}</p>
        </div>
        <div
          className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity flex-shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {isUnread && (
            <button
              type="button"
              data-testid={`mark-read-${notif.id}`}
              onClick={() => onMarkRead(notif.id)}
              className="w-6 h-6 rounded-full glass-icon-btn text-muted hover:text-[color:var(--gold-champagne)]"
              title="Mark as read"
              aria-label="Mark as read"
            >
              <Check className="w-3 h-3" strokeWidth={2} />
            </button>
          )}
          <button
            type="button"
            data-testid={`delete-notif-${notif.id}`}
            onClick={() => onDelete(notif.id)}
            className="w-6 h-6 rounded-full glass-icon-btn text-muted hover:text-rose-400"
            title="Delete"
            aria-label="Delete notification"
          >
            <Trash2 className="w-3 h-3" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </div>
  );
};

export default Navbar;
