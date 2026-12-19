import { useEffect } from 'react';

/**
 * Shared dismissible popover interaction hook.
 * Handles outside pointerdown, Escape key, and external scroll without
 * rendering a full-screen blocking overlay.
 */
export function useDismissiblePopover({
  isOpen,
  onClose,
  popoverRef,
  triggerRef,
  extraRefs = []
}) {
  useEffect(() => {
    if (!isOpen) return undefined;

    const isInsideTargets = (target) => {
      if (!target) return false;
      if (popoverRef?.current?.contains(target)) return true;
      if (triggerRef?.current?.contains(target)) return true;
      return extraRefs.some((ref) => ref?.current?.contains(target));
    };

    const handlePointerDown = (event) => {
      if (!isInsideTargets(event.target)) {
        onClose();
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        onClose();
        if (triggerRef?.current && typeof triggerRef.current.focus === 'function') {
          triggerRef.current.focus();
        }
      }
    };

    const handleScroll = (event) => {
      // Allow scrolling inside the popover itself (e.g., notification list)
      if (popoverRef?.current?.contains(event.target)) return;
      onClose();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [isOpen, onClose, popoverRef, triggerRef, extraRefs]);
}

export default useDismissiblePopover;
