/**
 * @module components/ui/EarnPathTooltip
 *
 * Lightweight portal-anchored tooltip for calm earn-path hints on locked
 * cosmetic cards. Mounts into `document.body` so tooltips are never clipped
 * by ancestor `overflow-hidden`, `transform`, or `backdrop-filter` layers.
 *
 * Supports mouse hover, keyboard focus (bubbling `onFocus`/`onBlur`), and
 * `Escape` dismissal without popups, timers, or dark patterns.
 */

import type React from 'react';
import { useState, useRef, useEffect, useCallback, useId } from 'react';
import { createPortal } from 'react-dom';
import { clsx } from 'clsx';

export interface EarnPathTooltipProps {
  /** Calm tooltip copy or content. */
  content: React.ReactNode;
  /** Optional stable `data-testid` on the portaled tooltip bubble. */
  testID?: string;
  /** Trigger element or render prop receiving `aria-describedby` when open. */
  children:
    | React.ReactNode
    | ((triggerProps: { 'aria-describedby'?: string }) => React.ReactNode);
  /** Extra classes for the trigger wrapper. */
  className?: string;
}

const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 8;

export const EarnPathTooltip: React.FC<EarnPathTooltipProps> = ({
  content,
  testID,
  children,
  className,
}) => {
  const generatedId = useId();
  const tooltipId = testID ?? `earn-path-tooltip-${generatedId}`;
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: 'top' | 'bottom' }>({
    top: -9999,
    left: -9999,
    placement: 'top',
  });

  const triggerRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current || !tooltipRef.current || typeof window === 'undefined') return;

    const triggerRect = triggerRef.current.getBoundingClientRect();
    const tooltipWidth = tooltipRef.current.offsetWidth || 200;
    const tooltipHeight = tooltipRef.current.offsetHeight || 64;

    const spaceAbove = triggerRect.top;
    const placement: 'top' | 'bottom' =
      spaceAbove >= tooltipHeight + TRIGGER_GAP + VIEWPORT_MARGIN ? 'top' : 'bottom';

    const rawTop =
      placement === 'top'
        ? triggerRect.top - tooltipHeight - TRIGGER_GAP
        : triggerRect.bottom + TRIGGER_GAP;

    const centeredLeft = triggerRect.left + triggerRect.width / 2 - tooltipWidth / 2;
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - tooltipWidth - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(centeredLeft, VIEWPORT_MARGIN), maxLeft);

    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - tooltipHeight - VIEWPORT_MARGIN);
    const top = Math.min(Math.max(rawTop, VIEWPORT_MARGIN), maxTop);

    setCoords({ top, left, placement });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();

    const handleScrollOrResize = () => updatePosition();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearTimers();
        setIsOpen(false);
      }
    };

    window.addEventListener('scroll', handleScrollOrResize, { passive: true, capture: true });
    window.addEventListener('resize', handleScrollOrResize, { passive: true });
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, updatePosition, clearTimers]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const handleMouseEnter = () => {
    clearTimers();
    openTimerRef.current = setTimeout(() => {
      setIsOpen(true);
    }, 120);
  };

  const handleMouseLeave = () => {
    clearTimers();
    closeTimerRef.current = setTimeout(() => {
      setIsOpen(false);
    }, 80);
  };

  const handleFocus = () => {
    clearTimers();
    setIsOpen(true);
  };

  const handleBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    clearTimers();
    setIsOpen(false);
  };

  const triggerNode =
    typeof children === 'function'
      ? children({ 'aria-describedby': isOpen ? tooltipId : undefined })
      : children;

  return (
    <>
      <div
        ref={triggerRef}
        className={clsx('w-full', className)}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onFocus={handleFocus}
        onBlur={handleBlur}
      >
        {triggerNode}
      </div>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tooltipRef}
            id={tooltipId}
            role="tooltip"
            data-testid={testID}
            data-placement={coords.placement}
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              zIndex: 9999,
              pointerEvents: 'none',
            }}
            className={clsx(
              'rounded-lg border border-slate-700/80 bg-slate-900/95 px-2.5 py-2',
              'text-xs text-slate-200 shadow-xl shadow-black/50 backdrop-blur-md',
              'select-none pointer-events-none',
            )}
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
};
