import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  BellRing,
  ShieldAlert,
  CalendarDays,
  ListChecks,
  Megaphone,
  Clock,
  X,
  ArrowUpRight,
  Check
} from 'lucide-react';
import { useNotifications } from '../../context/NotificationContext';
import { MOTION_EASE } from '../../lib/motion';

const CATEGORY_LABEL = {
  summon: 'MANAGER REQUEST',
  meeting: 'MEETING',
  meeting_reminder: 'MEETING REMINDER',
  task: 'TASK ASSIGNED',
  announcement: 'ANNOUNCEMENT',
  reminder: 'REMINDER',
  alert: 'SECURITY & OPS ALERT',
  system: 'SYSTEM'
};

function CategoryIcon({ category, className = 'w-4 h-4' }) {
  const props = { className: `${className} text-secondary flex-shrink-0`, strokeWidth: 1.75 };
  switch (category) {
    case 'summon':
      return <BellRing {...props} className={`${className} text-[color:var(--gold-champagne)] flex-shrink-0`} />;
    case 'meeting':
    case 'meeting_reminder':
      return <CalendarDays {...props} />;
    case 'task':
      return <ListChecks {...props} />;
    case 'announcement':
      return <Megaphone {...props} />;
    case 'reminder':
      return <Clock {...props} />;
    default:
      return <ShieldAlert {...props} />;
  }
}

function formatRelativeTime(iso) {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 45) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function NotificationOverlaySystem() {
  const navigate = useNavigate();
  const {
    activeSummons,
    criticalQueue,
    toastQueue,
    respondToSummon,
    acknowledgeNotification,
    dismissToast
  } = useNotifications();

  const [summonNote, setSummonNote] = useState('');
  const [busyId, setBusyId] = useState(null);

  const currentSummon = activeSummons[0] || null;
  const currentCritical = !currentSummon ? criticalQueue[0] || null : null;

  const handleSummonResponse = async (summonId, status) => {
    setBusyId(summonId);
    try {
      await respondToSummon(summonId, status, summonNote);
      setSummonNote('');
    } finally {
      setBusyId(null);
    }
  };

  const handleActionClick = async (notif, action) => {
    if (action.action === 'external_link' && action.url) {
      window.open(action.url, '_blank', 'noopener,noreferrer');
      dismissToast(notif.id);
      return;
    }
    if (action.action === 'navigate' && action.url) {
      navigate(action.url);
      dismissToast(notif.id);
      return;
    }
    if (action.action === 'ack') {
      await acknowledgeNotification(notif.id, 'acknowledged');
    }
  };

  return (
    <>
      {/* 1. EMPLOYEE SUMMON — Authoritative Understated Liquid Glass Overlay */}
      <AnimatePresence>
        {currentSummon && (
          <motion.div
            key={`summon-${currentSummon.id}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: MOTION_EASE }}
            data-testid="summon-overlay"
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ opacity: 0, y: 8, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.985 }}
              transition={{ duration: 0.22, ease: MOTION_EASE }}
              className="relative w-full max-w-md rounded-2xl liquid-glass-surface overflow-hidden"
            >
              <div className="h-[1px] w-full bg-gradient-to-r from-transparent via-[color:var(--gold)]/70 to-transparent" />
              <div className="px-6 pt-5 pb-4 border-b border-[color:var(--glass-border-subtle)] flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full glass-icon-btn flex items-center justify-center">
                    <BellRing className="w-4 h-4 text-[color:var(--gold-champagne)]" strokeWidth={1.75} />
                  </div>
                  <div>
                    <p className="text-[10.5px] font-semibold tracking-[0.16em] uppercase text-[color:var(--gold-champagne)]">
                      MANAGER REQUEST
                    </p>
                    <h2 className="text-[15px] font-semibold text-primary mt-0.5">
                      {currentSummon.requesterName} requested your presence
                    </h2>
                  </div>
                </div>
                <span className="text-[11px] text-muted pt-0.5">
                  {formatRelativeTime(currentSummon.sentAt)}
                </span>
              </div>

              <div className="p-6 space-y-4">
                <div className="rounded-xl bg-[var(--surface-inset)] border border-[color:var(--glass-border-subtle)] px-4 py-3.5">
                  <p className="text-[13.5px] text-primary leading-relaxed">
                    "{currentSummon.message}"
                  </p>
                  {currentSummon.location && (
                    <p className="mt-2 text-xs text-secondary">
                      Location: <span className="font-medium text-primary">{currentSummon.location}</span>
                    </p>
                  )}
                </div>

                <input
                  type="text"
                  value={summonNote}
                  onChange={(e) => setSummonNote(e.target.value)}
                  placeholder="Optional short note (e.g. Joining in 2 mins)..."
                  className="w-full ops-input !rounded-full px-4 py-2 text-xs"
                />

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={busyId === currentSummon.id}
                    onClick={() => handleSummonResponse(currentSummon.id, 'on_my_way')}
                    data-testid="summon-onmyway-btn"
                    className="px-3.5 py-2 rounded-full ops-btn-primary text-xs disabled:opacity-50"
                  >
                    I'm on my way
                  </button>
                  <button
                    type="button"
                    disabled={busyId === currentSummon.id}
                    onClick={() => handleSummonResponse(currentSummon.id, 'acknowledged')}
                    data-testid="summon-ack-btn"
                    className="px-3.5 py-2 rounded-full ops-btn-secondary text-xs disabled:opacity-50"
                  >
                    Acknowledge
                  </button>
                  <button
                    type="button"
                    disabled={busyId === currentSummon.id}
                    onClick={() => handleSummonResponse(currentSummon.id, 'unavailable')}
                    data-testid="summon-unavailable-btn"
                    className="px-3.5 py-2 rounded-full ops-btn-danger text-xs disabled:opacity-50"
                  >
                    Unavailable
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 2. CRITICAL NOTIFICATION — Persistent & Understated Liquid Glass Overlay */}
      <AnimatePresence>
        {currentCritical && (
          <motion.div
            key={`critical-${currentCritical.id}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: MOTION_EASE }}
            data-testid="critical-notification-overlay"
            className="fixed inset-0 z-[95] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ opacity: 0, y: 8, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.985 }}
              transition={{ duration: 0.22, ease: MOTION_EASE }}
              className="w-full max-w-md rounded-2xl liquid-glass-surface overflow-hidden"
            >
              <div className="h-[1px] w-full bg-gradient-to-r from-transparent via-rose-400/70 to-transparent" />
              <div className="px-6 pt-5 pb-4 border-b border-[color:var(--glass-border-subtle)] flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full glass-icon-btn flex items-center justify-center">
                    <ShieldAlert className="w-4 h-4 text-[color:var(--tone-danger-text)]" strokeWidth={1.75} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
                      <span className="text-[10.5px] font-semibold tracking-[0.16em] uppercase text-[color:var(--tone-danger-text)]">
                        CRITICAL · ACKNOWLEDGEMENT REQUIRED
                      </span>
                    </div>
                    <h3 className="text-[15px] font-semibold text-primary mt-0.5">{currentCritical.title}</h3>
                  </div>
                </div>
              </div>

              <div className="p-6 space-y-4">
                <p className="text-[13px] text-secondary leading-relaxed">{currentCritical.message}</p>
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span>{currentCritical.sender?.name ? `From ${currentCritical.sender.name}` : 'CentralOps System'}</span>
                  <span>{formatRelativeTime(currentCritical.createdAt)}</span>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  {(currentCritical.actions || [])
                    .filter((a) => a.action !== 'ack')
                    .slice(0, 1)
                    .map((act, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => handleActionClick(currentCritical, act)}
                        className="px-4 py-2 rounded-full ops-btn-secondary text-xs inline-flex items-center gap-1"
                      >
                        {act.label}
                        <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.75} />
                      </button>
                    ))}
                  <button
                    type="button"
                    onClick={() => acknowledgeNotification(currentCritical.id, 'acknowledged')}
                    data-testid="critical-ack-btn"
                    className="px-4 py-2 rounded-full ops-btn-danger text-xs inline-flex items-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" strokeWidth={2} />
                    Acknowledge
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 3. COMPACT LIQUID GLASS FLOATING POPUPS (Important / High-Priority Only, Max 2) */}
      <div
        data-testid="notification-toast-stack"
        className="fixed top-[74px] right-4 z-[85] flex flex-col gap-2.5 w-[calc(100vw-2rem)] sm:w-[360px] pointer-events-none"
      >
        <AnimatePresence>
          {toastQueue.map((notif) => {
            const meetLink = notif.metadata?.meetingLink;
            const catLabel = CATEGORY_LABEL[notif.category] || 'NOTIFICATION';
            const isHigh = notif.priority === 'high';

            return (
              <motion.div
                key={notif.id}
                initial={{ opacity: 0, y: -8, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6, scale: 0.985 }}
                transition={{ duration: 0.2, ease: MOTION_EASE }}
                className="pointer-events-auto rounded-2xl liquid-glass-surface overflow-hidden hover:border-[color:var(--border-strong)] transition-colors"
              >
                {isHigh && (
                  <div className="h-[1px] w-full bg-gradient-to-r from-transparent via-[color:var(--gold)]/55 to-transparent" />
                )}
                <div className="px-4 py-3.5">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="mt-0.5 w-7 h-7 rounded-full glass-icon-btn flex items-center justify-center flex-shrink-0">
                        <CategoryIcon category={notif.category} className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 mb-0.5">
                          <span className="text-[10px] font-semibold tracking-[0.14em] uppercase text-muted">
                            {catLabel}
                          </span>
                          {isHigh && (
                            <span className="w-1.5 h-1.5 rounded-full bg-[color:var(--gold-champagne)]" title="Important" />
                          )}
                          <span className="text-[10.5px] text-muted">
                            {formatRelativeTime(notif.createdAt)}
                          </span>
                        </div>
                        <h4 className="text-[13px] font-semibold text-primary leading-snug truncate">
                          {notif.title}
                        </h4>
                        <p className="mt-0.5 text-xs text-secondary leading-relaxed line-clamp-2">
                          {notif.message}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => dismissToast(notif.id)}
                      className="w-6 h-6 rounded-full glass-btn-ghost flex items-center justify-center text-muted hover:text-primary flex-shrink-0"
                      aria-label="Dismiss notification"
                    >
                      <X className="w-3.5 h-3.5" strokeWidth={1.75} />
                    </button>
                  </div>

                  {(meetLink || notif.actionUrl || (notif.actions && notif.actions.length > 0)) && (
                    <div className="mt-2.5 flex items-center gap-2 pl-9">
                      {meetLink && (
                        <a
                          href={meetLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => dismissToast(notif.id)}
                          className="px-3 py-1 rounded-full ops-btn-primary text-[11px] inline-flex items-center gap-1"
                        >
                          Join meeting
                          <ArrowUpRight className="w-3 h-3" strokeWidth={1.8} />
                        </a>
                      )}
                      {!meetLink && notif.actionUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            navigate(notif.actionUrl);
                            dismissToast(notif.id);
                          }}
                          className="px-3 py-1 rounded-full ops-btn-secondary text-[11px]"
                        >
                          {notif.category === 'task'
                            ? 'View task'
                            : notif.category?.startsWith('meeting')
                            ? 'View meeting'
                            : 'View details'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </>
  );
}
