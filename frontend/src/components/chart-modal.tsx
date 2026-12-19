"use client";

import { useEffect } from "react";
import { ChartWorkspace } from "@/components/chart-workspace";
import type { Signal } from "@/lib/api";

interface ChartModalProps {
  signal: Signal;
  onClose: () => void;
  /** Watch state + toggle shown in the header (signals page). */
  monitored?: boolean;
  onToggleMonitor?: (signal: Signal) => void;
}

/** Fullscreen overlay hosting the chart workspace — Escape closes. */
export function ChartModal({
  signal,
  onClose,
  monitored,
  onToggleMonitor,
}: ChartModalProps) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background/95 backdrop-blur-md">
      <ChartWorkspace
        signal={signal}
        onClose={onClose}
        monitored={monitored}
        onToggleMonitor={onToggleMonitor}
        revealSignal
        className="h-full"
      />
    </div>
  );
}
