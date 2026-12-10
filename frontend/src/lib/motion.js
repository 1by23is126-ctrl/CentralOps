export const MOTION_DURATION = {
  fast: 0.14,
  base: 0.22,
  slow: 0.34,
  chart: 0.65
};

export const MOTION_EASE = [0.22, 1, 0.36, 1];

export const MOTION_SPRING = {
  snappy: { type: 'spring', stiffness: 420, damping: 32, mass: 0.7 },
  gentle: { type: 'spring', stiffness: 280, damping: 28, mass: 0.9 },
  drawer: { type: 'spring', stiffness: 340, damping: 34, mass: 0.85 }
};

export const pageTransitionVariants = {
  initial: { opacity: 0, y: 8 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: MOTION_DURATION.base, ease: MOTION_EASE }
  },
  exit: {
    opacity: 0,
    y: -6,
    transition: { duration: MOTION_DURATION.fast, ease: MOTION_EASE }
  }
};

export const staggerContainerVariants = {
  initial: {},
  animate: {
    transition: {
      staggerChildren: 0.045,
      delayChildren: 0.02
    }
  }
};

export const staggerItemVariants = {
  initial: { opacity: 0, y: 10 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: MOTION_DURATION.base, ease: MOTION_EASE }
  }
};

export const modalBackdropVariants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: MOTION_DURATION.fast } },
  exit: { opacity: 0, transition: { duration: MOTION_DURATION.fast } }
};

export const modalContentVariants = {
  initial: { opacity: 0, scale: 0.97, y: 10 },
  animate: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: MOTION_SPRING.snappy
  },
  exit: {
    opacity: 0,
    scale: 0.97,
    y: 8,
    transition: { duration: MOTION_DURATION.fast, ease: MOTION_EASE }
  }
};

export const drawerVariants = {
  initial: { x: '100%' },
  animate: { x: 0, transition: MOTION_SPRING.drawer },
  exit: { x: '100%', transition: { duration: MOTION_DURATION.base, ease: MOTION_EASE } }
};

export const dropdownVariants = {
  initial: { opacity: 0, y: -6, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1, transition: MOTION_SPRING.snappy },
  exit: { opacity: 0, y: -4, scale: 0.97, transition: { duration: MOTION_DURATION.fast } }
};

export const messageVariants = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0, transition: { duration: MOTION_DURATION.base, ease: MOTION_EASE } }
};

export function isReducedMotionActive() {
  if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-reduced-motion') === 'true') {
    return true;
  }
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return false;
}
