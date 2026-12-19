import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  BellAlertIcon,
  ExclamationTriangleIcon,
  CalendarDaysIcon,
  CheckCircleIcon,
  XMarkIcon,
  ArrowTopRightOnSquareIcon,
  ClipboardDocumentCheckIcon,
  MegaphoneIcon,
  ClockIcon
} from '@heroicons/react/24/outline';
import { useNotifications } from '../../context/NotificationContext';

const PRIORITY_STYLES = {
  critical: {
    border: 'border-red-500/70',
    badge: 'bg-red-500/15 text-red-400 border border-red-500/40',
    accent: 'from-red-500/20 to-transparent',
    label: 'CRITICAL'
  },
  high: {
    border: 'border-amber-500/60',
    badge: 'bg-amber-500/15 text-amber-400 border border-amber-500/40',
    accent: 'from-amber-500/15 to-transparent',
    label: 'HIGH PRIORITY'
  },
  normal: {
    border: 'border-[var(--border-color)]',
    badge: 'bg-sky-500/15 text-sky-400 border border-sky-500/30',
    accent: 'from-sky-500/10 to-transparent',
    label: 'NORMAL'
  },
  informational: {
    border: 'border-[var(--border-color)]',
    badge: 'bg-slate-500/15 text-slate-400 border border-slate-500/30',
    accent: 'from-slate-500/5 to-transparent',
    label: 'INFO'
  }
};

function CategoryIcon({ category, className = 'w-5 h-5' }) {
  switch (category) {
    case 'summon':
      return <BellAlertIcon className={`${className} text-amber-400`} />;
    case 'meeting':
    case 'meeting_reminder':
      return <CalendarDaysIcon className={`${className} text-indigo-400`} />;
    case 'task':
      return <ClipboardDocumentCheckIcon className={`${className} text-emerald-400`} />;
    case 'announcement':
      return <MegaphoneIcon className={`${className} text-purple-400`} />;
    case 'reminder':
      return <ClockIcon className={`${className} text-sky-400`} />;
    default:
      return <ExclamationTriangleIcon className={`${className} text-amber-400`} />;
  }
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
      {/* 1. EMPLOYEE SUMMON ATTENTION OVERLAY */}
      <AnimatePresence>
        {currentSummon && (
          <motion.div
            key={`summon-${currentSummon.id}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            data-testid="summon-overlay"
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ scale: 0.94, y: 16 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-lg rounded-2xl border-2 border-amber-500/80 bg-[var(--surface-card)] shadow-2xl overflow-hidden"
            >
              <div className="bg-gradient-to-r from-amber-500/20 via-red-500/15 to-transparent px-6 py-4 border-b border-[var(--border-color)] flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-amber-500/20 border border-amber-500/40 animate-pulse">
                    <BellAlertIcon className="w-6 h-6 text-amber-400" />
                  </div>
                  <div>
                    <p className="text-xs font-bold tracking-widest uppercase text-amber-400">
                      ATTENTION REQUIRED
                    </p>
                    <h2 className="text-lg font-semibold text-primary">
                      A request from {currentSummon.requesterName}
                    </h2>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-bold uppercase bg-red-500/20 text-red-400 border border-red-500/40">
                  {String(currentSummon.priority || 'high').toUpperCase()}
                </span>
              </div>

              <div className="p-6 space-y-5">
                <div className="rounded-xl bg-[var(--surface-subtle)] border border-[var(--border-color)] p-4">
                  <p className="text-base font-medium text-primary leading-relaxed">
                    "{currentSummon.message}"
                  </p>
                  {currentSummon.location && (
                    <p className="mt-2 text-xs text-secondary">
                      Location: <span className="font-semibold text-primary">{currentSummon.location}</span>
                    </p>
                  )}
                  <p className="mt-2 text-xs text-secondary">
                    Sent {new Date(currentSummon.sentAt).toLocaleTimeString()}
                  </p>
                </div>

                <input
                  type="text"
                  value={summonNote}
                  onChange={(e) => setSummonNote(e.target.value)}
                  placeholder="Optional note for manager (e.g., Wrapping up a call, 2 mins)..."
                  className="w-full rounded-lg border border-[var(--border-color)] bg-[var(--surface-subtle)] px-3 py-2 text-sm text-primary focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                />

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    disabled={busyId === currentSummon.id}
                    onClick={() => handleSummonResponse(currentSummon.id, 'acknowledged')}
                    data-testid="summon-ack-btn"
                    className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition disabled:opacity-50"
                  >
                    ACKNOWLEDGE
                  </button>
                  <button
                    type="button"
                    disabled={busyId === currentSummon.id}
                    onClick={() => handleSummonResponse(currentSummon.id, 'on_my_way')}
                    data-testid="summon-onmyway-btn"
                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm transition disabled:opacity-50"
                  >
                    I'M ON MY WAY
                  </button>
                  <button
                    type="button"
                    disabled={busyId === currentSummon.id}
                    onClick={() => handleSummonResponse(currentSummon.id, 'unavailable')}
                    data-testid="summon-unavailable-btn"
                    className="px-4 py-2.5 rounded-xl border border-[var(--border-color)] hover:bg-[var(--surface-subtle)] text-primary font-semibold text-sm transition disabled:opacity-50"
                  >
                    UNAVAILABLE
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 2. CRITICAL NOTIFICATION OVERLAY (Remains visible until acknowledged) */}
      <AnimatePresence>
        {currentCritical && (
          <motion.div
            key={`critical-${currentCritical.id}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            data-testid="critical-notification-overlay"
            className="fixed inset-0 z-[95] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ scale: 0.95, y: 12 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-lg rounded-2xl border-2 border-red-500/80 bg-[var(--surface-card)] shadow-2xl overflow-hidden"
            >
              <div className="bg-gradient-to-r from-red-500/20 to-transparent px-6 py-4 border-b border-[var(--border-color)] flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-red-500/20 border border-red-500/40">
                    <ExclamationTriangleIcon className="w-6 h-6 text-red-400" />
                  </div>
                  <div>
                    <span className="text-xs font-bold tracking-widest uppercase text-red-400">
                      CRITICAL ALERT · ACKNOWLEDGEMENT REQUIRED
                    </span>
                    <h3 className="text-base font-semibold text-primary">{currentCritical.title}</h3>
                  </div>
                </div>
              </div>

              <div className="p-6 space-y-4">
                <p className="text-sm text-primary leading-relaxed">{currentCritical.message}</p>
                <div className="flex items-center justify-between text-xs text-secondary">
                  <span>{currentCritical.sender?.name ? `From: ${currentCritical.sender.name}` : 'CentralOps System'}</span>
                  <span>{new Date(currentCritical.createdAt).toLocaleString()}</span>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                  {(currentCritical.actions || [])
                    .filter((a) => a.action !== 'ack')
                    .map((act, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => handleActionClick(currentCritical, act)}
                        className="px-4 py-2 rounded-xl border border-[var(--border-color)] hover:bg-[var(--surface-subtle)] text-sm font-medium text-primary flex items-center gap-1.5"
                      >
                        {act.label}
                        <ArrowTopRightOnSquareIcon className="w-4 h-4" />
                      </button>
                    ))}
                  <button
                    type="button"
                    onClick={() => acknowledgeNotification(currentCritical.id, 'acknowledged')}
                    data-testid="critical-ack-btn"
                    className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-semibold flex items-center gap-1.5"
                  >
                    <CheckCircleIcon className="w-4 h-4" />
                    ACKNOWLEDGE
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 3. FLOATING POP-UP NOTIFICATION STACK (High / Normal / Informational) */}
      <div
        data-testid="notification-toast-stack"
        className="fixed top-20 right-4 z-[85] flex flex-col gap-3 w-[calc(100vw-2rem)] sm:w-96 pointer-events-none"
      >
        <AnimatePresence>
          {toastQueue.map((notif) => {
            const style = PRIORITY_STYLES[notif.priority] || PRIORITY_STYLES.normal;
            const isHigh = notif.priority === 'high';
            const meetLink = notif.metadata?.meetingLink;

            return (
              <motion.div
                key={notif.id}
                initial={{ opacity: 0, x: 40, scale: 0.96 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, x: 40, scale: 0.95 }}
                transition={{ duration: 0.2 }}
                className={`pointer-events-auto rounded-2xl border ${style.border} bg-[var(--surface-card)] shadow-2xl overflow-hidden backdrop-blur-md`}
              >
                <div className={`bg-gradient-to-r ${style.accent} px-4 py-3`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="mt-0.5 shrink-0">
                        <CategoryIcon category={notif.category} className={isHigh ? 'w-6 h-6' : 'w-5 h-5'} />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold tracking-wider uppercase ${style.badge}`}>
                            {style.label}
                          </span>
                          <span className="text-[11px] text-secondary">
                            {new Date(notif.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                        <h4 className={`font-semibold text-primary leading-snug ${isHigh ? 'text-sm' : 'text-[13px]'}`}>
                          {notif.title}
                        </h4>
                        <p className="mt-1 text-xs text-secondary leading-relaxed line-clamp-3">
                          {notif.message}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => dismissToast(notif.id)}
                      className="p-1 rounded-lg text-secondary hover:text-primary hover:bg-[var(--surface-subtle)] shrink-0"
                      aria-label="Dismiss notification"
                    >
                      <XMarkIcon className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Contextual Action Buttons */}
                  <div className="mt-3 flex flex-wrap items-center gap-2 pl-7">
                    {meetLink && (
                      <a
                        href={meetLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => dismissToast(notif.id)}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1"
                      >
                        JOIN MEETING
                        <ArrowTopRightOnSquareIcon className="w-3.5 h-3.5" />
                      </a>
                    )}
                    {(notif.actions || [])
                      .filter((a) => !(meetLink && a.label === 'JOIN MEETING'))
                      .slice(0, 2)
                      .map((act, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => handleActionClick(notif, act)}
                          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-color)] hover:bg-[var(--surface-subtle)] text-xs font-medium text-primary"
                        >
                          {act.label}
                        </button>
                      ))}
                    {notif.actionUrl && (!notif.actions || notif.actions.length === 0) && (
                      <button
                        type="button"
                        onClick={() => {
                          navigate(notif.actionUrl);
                          dismissToast(notif.id);
                        }}
                        className="px-2.5 py-1.5 rounded-lg border border-[var(--border-color)] hover:bg-[var(--surface-subtle)] text-xs font-medium text-primary"
                      >
                        VIEW DETAILS
                      </button>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </>
  );
}
