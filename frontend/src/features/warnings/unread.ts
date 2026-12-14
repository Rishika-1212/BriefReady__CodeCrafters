import { useCallback, useEffect, useState } from 'react';
import { api, getApiMode } from '../../lib/api';

/** Fired after a warning is read so the sidebar badge refreshes at once. */
export const WARNINGS_CHANGED = 'briefready:warnings-changed';
const POLL_MS = 60_000;

/**
 * Unread warning count for the signed-in client / freelancer, fetched from the API (not stored locally).
 * Refreshes on `refreshKey` changes (route navigation), when the tab regains focus, after a read, and every minute.
 */
export function useUnreadWarnings(enabled: boolean, refreshKey?: string): number {
  const [count, setCount] = useState(0);
  const load = useCallback(() => {
    if (!enabled || getApiMode() !== 'live') {
      setCount(0);
      return;
    }
    api.warnings.mine().then(
      (list) => setCount(list.filter((w) => !w.is_read).length),
      () => undefined, // a badge must never break navigation
    );
  }, [enabled]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  useEffect(() => {
    if (!enabled) return undefined;
    const timer = window.setInterval(load, POLL_MS);
    window.addEventListener('focus', load);
    window.addEventListener(WARNINGS_CHANGED, load);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
      window.removeEventListener(WARNINGS_CHANGED, load);
    };
  }, [enabled, load]);

  return count;
}
