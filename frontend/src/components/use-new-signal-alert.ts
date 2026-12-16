"use client";

import { useEffect, useRef } from "react";
import { playAlertSound, primeAudio } from "@/lib/sound";
import type { Signal } from "@/lib/api";

/**
 * Rings the alert sound whenever a signal newer than the last seen one
 * appears at the top of the polled list. Pass the same signal array the
 * page already polls; the hook keeps its own cursor.
 */
export function useNewSignalAlert(signals: Signal[], enabled = true): void {
  const lastSeenRef = useRef<string | null>(null);
  const primedRef = useRef(false);

  useEffect(() => {
    if (!enabled || signals.length === 0) return;

    // The first pass only primes the cursor (and the audio context, which
    // browsers require a user gesture for) — no sound for history.
    // Take the genuinely newest rather than trusting the API's ordering.
    const newest = signals.reduce((best, signal) =>
      (signal.detected_at ?? "") > (best.detected_at ?? "") ? signal : best
    );
    if (!primedRef.current) {
      primedRef.current = true;
      lastSeenRef.current = newest.id;
      void primeAudio();
      return;
    }

    if (lastSeenRef.current === newest.id) return;
    // A changed newest id means at least one new signal landed.
    lastSeenRef.current = newest.id;
    void playAlertSound();
  }, [signals, enabled]);
}
