import React, { useState, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDown, Check } from 'lucide-react';
import { MOTION_SPRING, dropdownVariants } from '../../lib/motion';
import useDismissiblePopover from '../../hooks/useDismissiblePopover';

const BUTTON_VARIANTS = {
  primary: 'ops-btn-primary rounded-full',
  secondary: 'ops-btn-secondary rounded-full',
  danger: 'ops-btn-danger rounded-full',
  ghost: 'glass-btn-ghost'
};

const BUTTON_SIZES = {
  sm: 'h-8 px-3.5 text-xs',
  md: 'h-9 px-4 text-xs sm:text-[13px]',
  lg: 'h-11 px-5 text-sm'
};

const ICON_SIZES = {
  sm: 'w-7 h-7',
  md: 'w-8 h-8',
  lg: 'w-9 h-9'
};

export const GlassSurface = React.forwardRef(
  ({ children, className = '', as: Component = 'div', ...props }, ref) => (
    <Component ref={ref} className={`liquid-glass-surface ${className}`} {...props}>
      {children}
    </Component>
  )
);
GlassSurface.displayName = 'GlassSurface';

export const GlassButton = React.forwardRef(
  (
    {
      children,
      variant = 'secondary',
      size = 'md',
      className = '',
      type = 'button',
      disabled = false,
      ...props
    },
    ref
  ) => (
    <button
      ref={ref}
      type={type}
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-2 font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--gold)] select-none ${
        BUTTON_VARIANTS[variant] || BUTTON_VARIANTS.secondary
      } ${BUTTON_SIZES[size] || BUTTON_SIZES.md} ${className}`}
      {...props}
    >
      {children}
    </button>
  )
);
GlassButton.displayName = 'GlassButton';

export const GlassIconButton = React.forwardRef(
  ({ children, size = 'md', className = '', type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={`glass-icon-btn focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--gold)] select-none ${
        ICON_SIZES[size] || ICON_SIZES.md
      } ${className}`}
      {...props}
    >
      {children}
    </button>
  )
);
GlassIconButton.displayName = 'GlassIconButton';

export const GlassNavigation = ({ children, className = '', ...props }) => (
  <nav className={`liquid-glass-surface ${className}`} {...props}>
    {children}
  </nav>
);

export const GlassNavigationItem = ({
  active = false,
  layoutId = 'glass-nav-pill',
  icon: Icon,
  label,
  collapsed = false,
  className = '',
  children,
  ...props
}) => (
  <div
    className={`group relative flex items-center gap-2.5 px-3 py-1.5 liquid-glass-pill text-[13.5px] font-medium border border-transparent ${
      collapsed ? 'lg:justify-center lg:px-0 lg:py-2' : ''
    } ${active ? 'text-primary' : 'text-secondary hover:text-primary'} ${className}`}
    {...props}
  >
    {active && (
      <motion.span
        layoutId={layoutId}
        transition={MOTION_SPRING.snappy}
        className="absolute inset-0 liquid-glass-pill-active rounded-full -z-10"
        aria-hidden="true"
      />
    )}
    {Icon && (
      <Icon
        strokeWidth={active ? 1.9 : 1.65}
        className={`w-4 h-4 flex-shrink-0 ${active ? 'text-primary' : 'text-muted group-hover:text-primary'}`}
      />
    )}
    {label && <span className={`truncate ${collapsed ? 'lg:hidden' : ''}`}>{label}</span>}
    {children}
  </div>
);

export const GlassDropdown = ({ children, className = '', ...props }) => (
  <div
    className={`liquid-glass-surface rounded-2xl shadow-2xl p-1.5 ${className}`}
    {...props}
  >
    {children}
  </div>
);

export const GlassSegmentedControl = ({
  options = [],
  value,
  onChange,
  layoutId = 'glass-segmented-lens',
  className = '',
  ariaLabel = 'Segmented Control'
}) => (
  <div
    role="radiogroup"
    aria-label={ariaLabel}
    className={`relative inline-grid max-w-full overflow-x-auto p-1 liquid-glass-lens-track ${className}`}
    style={{ gridTemplateColumns: `repeat(${Math.max(1, options.length)}, minmax(0, 1fr))` }}
  >
    {options.map((opt) => {
      const isActive = value === opt.value;
      const Icon = opt.icon;
      return (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={isActive}
          onClick={() => onChange(opt.value)}
          className={`relative z-10 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--gold)] ${
            isActive ? 'text-primary' : 'text-secondary hover:text-primary'
          }`}
        >
          {isActive && (
            <motion.span
              layoutId={layoutId}
              transition={MOTION_SPRING.snappy}
              className="absolute inset-0 liquid-glass-lens-thumb -z-10 overflow-hidden"
              aria-hidden="true"
            >
              <span className="pointer-events-none absolute inset-x-2 top-[2px] h-[40%] rounded-full bg-gradient-to-b from-white/25 to-transparent" />
            </motion.span>
          )}
          {Icon && <Icon className="w-3.5 h-3.5 flex-shrink-0" strokeWidth={isActive ? 2 : 1.65} />}
          <span>{opt.label}</span>
        </button>
      );
    })}
  </div>
);

export const GlassToggle = ({
  checked = false,
  onChange,
  disabled = false,
  label,
  className = ''
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => !disabled && onChange?.(!checked)}
    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--gold)] disabled:cursor-not-allowed disabled:opacity-45 ${
      checked
        ? 'bg-[color:var(--gold-soft)] border border-[color:var(--border-strong)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)]'
        : 'liquid-glass-lens-track'
    } ${className}`}
  >
    <motion.span
      layout
      transition={MOTION_SPRING.toggle}
      className={`pointer-events-none block h-[18px] w-[18px] rounded-full liquid-glass-lens-thumb ${
        checked ? 'translate-x-5 ring-1 ring-[color:var(--gold-champagne)]/70' : 'translate-x-0.5'
      }`}
    />
  </button>
);

export const GlassSelect = ({
  options = [],
  value,
  onChange,
  placeholder = 'Select an option...',
  disabled = false,
  className = '',
  testId,
  ariaLabel
}) => {
  const [open, setOpen] = useState(false);
  const [focusIdx, setFocusIdx] = useState(0);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const listboxId = React.useId();

  const close = useCallback(() => setOpen(false), []);

  useDismissiblePopover({
    isOpen: open,
    onClose: close,
    popoverRef: menuRef,
    triggerRef
  });

  const selectedOption = options.find((opt) => String(opt.value) === String(value));

  const handleKeyDown = (e) => {
    if (disabled) return;
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      const idx = Math.max(
        0,
        options.findIndex((o) => String(o.value) === String(value))
      );
      setFocusIdx(idx);
      setOpen(true);
      return;
    }
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusIdx((i) => (i + 1) % Math.max(1, options.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusIdx((i) => (i - 1 + options.length) % Math.max(1, options.length));
    } else if (e.key === 'Enter' && options[focusIdx]) {
      e.preventDefault();
      onChange?.(options[focusIdx].value);
      setOpen(false);
    }
  };

  return (
    <div className={`relative ${className}`} onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-haspopup="listbox"
        aria-label={ariaLabel || placeholder}
        data-testid={testId}
        disabled={disabled}
        onClick={() => !disabled && setOpen((p) => !p)}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2 ops-input !rounded-xl text-xs sm:text-[13px] text-left cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <span className={`truncate ${selectedOption ? 'text-primary font-medium' : 'text-muted'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-muted flex-shrink-0 transition-transform duration-200 ${
            open ? 'rotate-180 text-[color:var(--gold-champagne)]' : ''
          }`}
          strokeWidth={1.75}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            ref={menuRef}
            variants={dropdownVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            role="listbox"
            id={listboxId}
            data-testid={testId ? `${testId}-menu` : undefined}
            className="absolute left-0 right-0 mt-1.5 liquid-glass-surface rounded-2xl shadow-2xl p-1.5 z-[60] max-h-60 overflow-y-auto"
          >
            {options.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted">No options available</p>
            ) : (
              <div className="space-y-0.5">
                {options.map((opt, idx) => {
                  const isSelected = String(opt.value) === String(value);
                  const isFocused = idx === focusIdx;
                  return (
                    <button
                      key={String(opt.value)}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onChange?.(opt.value);
                        setOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-xs text-left liquid-glass-pill transition-colors ${
                        isSelected
                          ? 'liquid-glass-pill-active text-primary font-semibold'
                          : isFocused
                          ? 'bg-[color:var(--glass-pill-hover)] text-primary'
                          : 'text-secondary hover:text-primary'
                      }`}
                    >
                      <span className="truncate">{opt.label}</span>
                      {isSelected && (
                        <Check className="w-3.5 h-3.5 text-[color:var(--gold-champagne)] flex-shrink-0" strokeWidth={2} />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
