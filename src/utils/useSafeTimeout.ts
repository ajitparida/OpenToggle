import { useCallback, useEffect, useRef } from 'react';

/**
 * Schedules browser timers that automatically cancel on component unmount.
 * When `replacePrevious` is true (default), scheduling a new timer clears any
 * pending timer from the same hook instance so rapid repeated actions (e.g. copy
 * buttons) never prematurely reset a newer transient state.
 */
export function useSafeTimeout() {
  const timersRef = useRef<Set<number>>(new Set());

  const clearAll = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current.clear();
  }, []);

  const schedule = useCallback(
    (callback: () => void, delayMs: number, replacePrevious = true): number => {
      if (replacePrevious) {
        clearAll();
      }
      const id = window.setTimeout(() => {
        timersRef.current.delete(id);
        callback();
      }, delayMs);
      timersRef.current.add(id);
      return id;
    },
    [clearAll]
  );

  useEffect(() => clearAll, [clearAll]);

  return { schedule, clearAll };
}
