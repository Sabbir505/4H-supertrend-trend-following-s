"use client";

import { useCallback, useState } from "react";
import { toggleMonitor } from "@/lib/api";

/**
 * The watchlist (signals marked "monitor"), mirrored from the server.
 *
 * A toggle shows immediately and is reconciled with the server's answer; if
 * the request fails the change rolls back and `error` says why. A freshly
 * polled server list is adopted only while nothing is mid-toggle, so a poll
 * can never flicker an optimistic change back.
 */
export function useWatchlist(serverIds: readonly string[] | undefined) {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set(serverIds));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [seen, setSeen] = useState(serverIds);

  // Adopt a new server list during render (the documented "adjust state on
  // prop change" pattern), skipping it while a toggle is still in flight.
  if (serverIds !== seen) {
    setSeen(serverIds);
    if (pending === 0) setIds(new Set(serverIds));
  }

  /** Resolves to whether the server ended up agreeing with the request. */
  const setWatched = useCallback(async (id: string, watching: boolean): Promise<boolean> => {
    const apply = (on: boolean) =>
      setIds((prev) => {
        const next = new Set(prev);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      });
    setError(null);
    setPending((count) => count + 1);
    apply(watching);
    try {
      const result = await toggleMonitor(id);
      apply(result.monitored);
      return result.monitored === watching;
    } catch {
      apply(!watching);
      setError(
        watching
          ? "Couldn't add this signal to the watchlist. Try again."
          : "Couldn't remove this signal from the watchlist. Try again."
      );
      return false;
    } finally {
      setPending((count) => count - 1);
    }
  }, []);

  return { ids, has: (id: string) => ids.has(id), setWatched, error };
}
