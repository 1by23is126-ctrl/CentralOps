import React, { useEffect, useState, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { XMarkIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import {
  MOTION_DURATION,
  MOTION_EASE,
  modalBackdropVariants,
  modalContentVariants,
  drawerVariants,
  dropdownVariants,
  isReducedMotionActive
} from '../lib/motion';

export const PageHeader = ({ icon: Icon, eyebrow, title, subtitle, badge, actions }) => (
  <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3.5 pb-4 border-b app-border">
    <div className="flex items-start gap-3.5 min-w-0">
      {Icon && (
        <div className="w-10 h-10 rounded-xl luxury-card flex items-center justify-center flex-shrink-0 mt-0.5 border border-[#d4af37]/25">
          <Icon className="w-5 h-5 text-[#e8cf88]" />
        </div>
      )}
      <div className="min-w-0">
        {eyebrow && (
          <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#e8cf88]/90 mb-0.5">
            {eyebrow}
          </p>
        )}
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-xl sm:text-2xl font-semibold text-primary tracking-tight">{title}</h1>
          {badge}
        </div>
        {subtitle && <p className="text-sm text-secondary mt-1">{subtitle}</p>}
      </div>
    </div>
    {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
  </header>
);

export const SpotlightCard = ({ children, className = '', featured = false, onClick, testId }) => {
  const cardRef = useRef(null);

  const handleMouseMove = (e) => {
    if (!cardRef.current || isReducedMotionActive()) return;
    const rect = cardRef.current.getBoundingClientRect();
    cardRef.current.style.setProperty('--spot-x', `${e.clientX - rect.left}px`);
    cardRef.current.style.setProperty('--spot-y', `${e.clientY - rect.top}px`);
  };

  return (
    <motion.div
      ref={cardRef}
      data-testid={testId}
      onClick={onClick}
      onMouseMove={handleMouseMove}
      whileHover={onClick ? { y: -2 } : undefined}
      transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
      className={`${featured ? 'luxury-card-featured' : 'luxury-card'} spotlight-card luxury-card-interactive rounded-xl ${className}`}
    >
      {children}
    </motion.div>
  );
};

export const SectionCard = ({ title, subtitle, action, featured = false, children, className = '' }) => (
  <section className={`${featured ? 'luxury-card-featured' : 'luxury-card'} rounded-xl overflow-hidden flex flex-col ${className}`}>
    {(title || action) && (
      <div className="px-4 sm:px-5 py-3.5 border-b app-border flex items-center justify-between gap-3">
        <div className="min-w-0">
          {title && <h2 className="text-[19px] sm:text-[20px] font-semibold text-primary tracking-tight leading-snug">{title}</h2>}
          {subtitle && <p className="text-[13px] text-secondary mt-0.5">{subtitle}</p>}
        </div>
        {action}
      </div>
    )}
    <div className="flex-1">{children}</div>
  </section>
);

export const AnimatedCounter = ({ value, decimals = 0, suffix = '' }) => {
  const numeric = typeof value === 'number' ? value : parseFloat(value);
  const isNumber = !Number.isNaN(numeric) && Number.isFinite(numeric);
  const [display, setDisplay] = useState(isNumber ? numeric : value);

  useEffect(() => {
    if (!isNumber) {
      setDisplay(value);
      return undefined;
    }
    if (isReducedMotionActive()) {
      setDisplay(numeric);
      return undefined;
    }
    let rafId = null;
    const duration = 550;
    const start = performance.now();
    const from = 0;

    const tick = (now) => {
      const elapsed = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - elapsed, 3);
      const current = from + (numeric - from) * eased;
      setDisplay(current);
      if (elapsed < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [numeric, isNumber, value]);

  if (!isNumber) return <>{value}</>;
  const formatted = decimals > 0 ? Number(display).toFixed(decimals) : Math.round(Number(display));
  return (
    <>
      {formatted}
      {suffix}
    </>
  );
};

export const CircularProgress = ({ value = 0, size = 88, strokeWidth = 7, color = 'var(--chart-gold)', label }) => {
  const clamped = Math.min(100, Math.max(0, Number(value) || 0));
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const dash = (clamped / 100) * circ;

  return (
    <div className="relative flex items-center justify-center flex-shrink-0" style={{ width: size, height: size }}>
      <svg className="w-full h-full -rotate-90" viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--track-bg)" strokeWidth={strokeWidth} fill="none" />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={color}
          strokeWidth={strokeWidth}
          fill="none"
          strokeLinecap="round"
          initial={{ strokeDasharray: `0 ${circ}` }}
          animate={{ strokeDasharray: `${dash} ${circ}` }}
          transition={{ duration: MOTION_DURATION.chart, ease: MOTION_EASE }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-lg font-semibold text-primary kpi-number leading-none">
          <AnimatedCounter value={clamped} />%
        </span>
        {label && <span className="text-[9px] text-muted mt-0.5">{label}</span>}
      </div>
    </div>
  );
};

export const OpsTabs = ({ tabs = [], activeTab, onChange, layoutGroup = 'ops-tabs' }) => (
  <div
    className="flex flex-wrap w-fit max-w-full items-center gap-1 p-1 liquid-glass-lens-track rounded-2xl sm:rounded-full"
    role="tablist"
  >
    {tabs.map((tab) => {
      const isActive = activeTab === tab.id;
      return (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={isActive}
          data-testid={tab.testId}
          onClick={() => onChange(tab.id)}
          className={`relative z-10 px-3 py-1.5 rounded-full text-xs sm:text-[13px] font-medium whitespace-nowrap transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--gold)] ${
            isActive ? 'text-primary' : 'text-secondary hover:text-primary'
          }`}
        >
          {isActive && (
            <motion.span
              layoutId={layoutGroup}
              transition={{ duration: MOTION_DURATION.base, ease: MOTION_EASE }}
              className="absolute inset-0 liquid-glass-pill-active rounded-full -z-10"
              aria-hidden="true"
            />
          )}
          <span>{tab.label}</span>
        </button>
      );
    })}
  </div>
);

export const OpsTooltip = ({ label, children }) => {
  const [open, setOpen] = useState(false);
  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {children}
      <AnimatePresence>
        {open && label && (
            <motion.span
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.12 }}
            role="tooltip"
            className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 px-2.5 py-1 rounded-md surface-bg border border-[color:var(--border-strong)] text-[11px] text-primary whitespace-nowrap shadow-lg z-50"
          >
            {label}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
};

export const OpsDropdown = ({ trigger, items = [], align = 'right' }) => {
  const [open, setOpen] = useState(false);
  const [focusIdx, setFocusIdx] = useState(0);

  const onKeyDown = (e) => {
    if (!open) return;
    if (e.key === 'Escape') setOpen(false);
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusIdx((i) => (i + 1) % Math.max(1, items.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusIdx((i) => (i - 1 + items.length) % Math.max(1, items.length));
    } else if (e.key === 'Enter' && items[focusIdx]) {
      e.preventDefault();
      items[focusIdx].onClick?.();
      setOpen(false);
    }
  };

  return (
    <div className="relative" onKeyDown={onKeyDown}>
      <div onClick={() => setOpen((p) => !p)}>{trigger}</div>
      <AnimatePresence>
        {open && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
            <motion.div
              variants={dropdownVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              className={`absolute ${align === 'left' ? 'left-0' : 'right-0'} mt-2 w-52 liquid-glass-surface rounded-2xl p-1.5 z-40 shadow-2xl`}
            >
              {items.map((item, idx) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    item.onClick?.();
                    setOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2 liquid-glass-pill text-xs flex items-center justify-between ${
                    idx === focusIdx ? 'liquid-glass-pill-active text-primary' : 'text-secondary hover:text-primary'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.hint && <span className="text-[10px] text-muted">{item.hint}</span>}
                </button>
              ))}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
};

const METRIC_ACCENTS = {
  gold: 'from-[#e8cf88] to-[#b88917]',
  emerald: 'from-emerald-400 to-emerald-600',
  blue: 'from-sky-400 to-blue-600',
  violet: 'from-violet-400 to-indigo-600',
  amber: 'from-amber-400 to-orange-500',
  danger: 'from-rose-400 to-red-600',
  neutral: 'from-slate-400 to-slate-600'
};

export const MetricStrip = ({ items = [] }) => (
  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
    {items.map((item) => {
      const barTone = METRIC_ACCENTS[item.tone] || METRIC_ACCENTS.gold;
      const Icon = item.icon;
      return (
        <SpotlightCard key={item.label} className="p-4 overflow-hidden">
          <div className={`h-[2px] w-10 rounded-full bg-gradient-to-r ${barTone} mb-2.5 opacity-85`} />
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-[0.06em] text-secondary">{item.label}</p>
              <p className="text-[32px] sm:text-[34px] xl:text-[36px] font-semibold text-primary kpi-number mt-1.5 leading-none">
                {typeof item.value === 'number' ? <AnimatedCounter value={item.value} /> : item.value}
              </p>
              {item.detail && <p className="text-[13px] text-secondary mt-1.5 truncate">{item.detail}</p>}
            </div>
            {Icon && (
              <div className="w-8 h-8 rounded-lg muted-bg border app-border flex items-center justify-center flex-shrink-0">
                <Icon className="w-4 h-4 text-[#e8cf88]" />
              </div>
            )}
          </div>
        </SpotlightCard>
      );
    })}
  </div>
);

const STATUS_TONES = {
  neutral: 'text-[color:var(--tone-neutral-text)] bg-[color:var(--tone-neutral-bg)] border-[color:var(--tone-neutral-border)]',
  success: 'text-[color:var(--tone-success-text)] bg-[color:var(--tone-success-bg)] border-[color:var(--tone-success-border)]',
  warning: 'text-[color:var(--tone-warning-text)] bg-[color:var(--tone-warning-bg)] border-[color:var(--tone-warning-border)]',
  danger: 'text-[color:var(--tone-danger-text)] bg-[color:var(--tone-danger-bg)] border-[color:var(--tone-danger-border)]',
  info: 'text-[color:var(--tone-info-text)] bg-[color:var(--tone-info-bg)] border-[color:var(--tone-info-border)]',
  violet: 'text-[color:var(--tone-violet-text)] bg-[color:var(--tone-violet-bg)] border-[color:var(--tone-violet-border)]',
  gold: 'text-[color:var(--tone-gold-text)] bg-[color:var(--tone-gold-bg)] border-[color:var(--tone-gold-border)]',
};

const DOT_TONES = {
  neutral: 'bg-slate-400',
  success: 'bg-emerald-500',
  warning: 'bg-amber-500',
  danger: 'bg-rose-500',
  info: 'bg-sky-500',
  violet: 'bg-violet-500',
  gold: 'bg-[color:var(--gold)]',
};

export const StatusPill = ({ label, tone = 'neutral', dot = true, testId }) => (
  <span
    data-testid={testId}
    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${STATUS_TONES[tone] || STATUS_TONES.neutral}`}
  >
    {dot && <span className={`w-1.5 h-1.5 rounded-full ${DOT_TONES[tone] || DOT_TONES.neutral}`} />}
    <span>{label}</span>
  </span>
);

export const LoadingState = ({ label = 'Loading workspace...' }) => (
  <div className="space-y-5" role="status" aria-live="polite" aria-label={label}>
    <div className="flex items-center justify-between gap-4 pb-5 border-b app-border">
      <div className="space-y-2">
        <div className="h-3 w-24 rounded shimmer-block" />
        <div className="h-6 w-48 rounded shimmer-block" />
      </div>
      <div className="h-8 w-28 rounded-lg shimmer-block" />
    </div>
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
      {[1, 2, 3, 4].map((i) => (
        <div key={i} className="h-28 rounded-xl shimmer-block border app-border" />
      ))}
    </div>
    <div className="h-64 rounded-xl shimmer-block border app-border" />
  </div>
);

export const ErrorBanner = ({ message, onRetry }) => {
  if (!message) return null;
  return (
    <motion.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      role="alert"
      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/25"
    >
      <div className="flex items-center gap-2.5">
        <ExclamationTriangleIcon className="w-4 h-4 text-rose-400 flex-shrink-0" />
        <p className="text-xs sm:text-sm text-rose-300">{message}</p>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="px-3 py-1 text-xs font-medium rounded-lg border border-rose-500/30 text-rose-200 hover:bg-rose-500/15 self-start sm:self-auto"
        >
          Retry
        </button>
      )}
    </motion.div>
  );
};

export const EmptyState = ({ icon: Icon, title = 'Nothing here yet', description, action }) => (
  <motion.div
    initial={{ opacity: 0, y: 6 }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ duration: MOTION_DURATION.base, ease: MOTION_EASE }}
    className="luxury-card rounded-xl px-5 py-9 text-center"
  >
    {Icon && (
      <div className="w-11 h-11 rounded-xl muted-bg border app-border flex items-center justify-center mx-auto mb-3">
        <Icon className="w-5 h-5 text-[#e8cf88]/80" />
      </div>
    )}
    <h3 className="text-base font-semibold text-primary">{title}</h3>
    {description && <p className="text-sm text-secondary mt-1 max-w-md mx-auto leading-relaxed">{description}</p>}
    {action && <div className="mt-4 flex justify-center">{action}</div>}
  </motion.div>
);

export const OpsModal = ({ open = true, onClose, title, subtitle, testId, wide = false, children }) => {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          variants={modalBackdropVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={title}
          data-testid={testId}
        >
          <button type="button" className="absolute inset-0 cursor-default" onClick={onClose} aria-label="Close modal" />
          <motion.div
            variants={modalContentVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            className={`relative w-full liquid-glass-surface rounded-2xl p-5 sm:p-6 shadow-2xl max-h-[90vh] overflow-y-auto ${
              wide ? 'max-w-2xl' : 'max-w-md'
            }`}
          >
            <div className="flex items-start justify-between gap-4 pb-4 mb-4 border-b border-[color:var(--glass-border-subtle)]">
              <div>
                <h2 className="text-base sm:text-lg font-semibold text-primary tracking-tight">{title}</h2>
                {subtitle && <p className="text-xs text-secondary mt-0.5">{subtitle}</p>}
              </div>
              <button
                type="button"
                onClick={onClose}
                data-testid="modal-close"
                aria-label="Close dialog"
                className="w-7 h-7 glass-icon-btn text-muted hover:text-primary"
              >
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export const OpsDrawer = ({ open = true, onClose, title, subtitle, testId, children }) => {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          variants={modalBackdropVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          className="fixed inset-0 z-[70] flex justify-end modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={title}
          data-testid={testId}
        >
          <button type="button" className="flex-1 cursor-default" onClick={onClose} aria-label="Close drawer" />
          <motion.div
            variants={drawerVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            className="relative w-full max-w-xl liquid-glass-surface border-l border-[color:var(--glass-border)] h-full flex flex-col shadow-2xl"
          >
            <div className="px-6 py-4 border-b border-[color:var(--glass-border-subtle)] flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-base sm:text-lg font-semibold text-primary truncate tracking-tight">{title}</h2>
                {subtitle && <p className="text-xs text-secondary mt-0.5 truncate">{subtitle}</p>}
              </div>
              <button
                type="button"
                onClick={onClose}
                data-testid="drawer-close"
                aria-label="Close drawer"
                className="w-7 h-7 glass-icon-btn text-muted hover:text-primary"
              >
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
