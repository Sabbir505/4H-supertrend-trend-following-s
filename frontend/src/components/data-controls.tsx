"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn, formatTimestamp } from "@/lib/utils";

/** Re-renders on an interval so relative times stay honest. */
export function useNow(intervalMs = 10_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function relative(seconds: number): string {
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

/** "5m ago" with the full timestamp on hover. Accepts ISO text or epoch ms. */
export function RelativeTime({
  at,
  className,
}: {
  at: string | number | null | undefined;
  className?: string;
}) {
  const now = useNow(30_000);
  const time = at == null ? NaN : typeof at === "number" ? at : new Date(at).getTime();
  if (!Number.isFinite(time)) return <span className={className}>—</span>;
  const absolute = typeof at === "number" ? new Date(at).toLocaleString() : formatTimestamp(String(at));
  return (
    <time dateTime={typeof at === "string" ? at : undefined} title={absolute} className={className}>
      {relative(Math.max(0, Math.round((now - time) / 1000)))}
    </time>
  );
}

function UpdatedAt({ at }: { at: number | null }) {
  const now = useNow();
  if (at == null) return null;
  return (
    <span
      className="text-xs text-muted-foreground"
      title={new Date(at).toLocaleTimeString()}
    >
      Updated {relative(Math.max(0, Math.round((now - at) / 1000)))}
    </span>
  );
}

/** Pause or resume a page's automatic refresh. */
export function LiveToggle({
  live,
  onChange,
}: {
  live: boolean;
  onChange: (live: boolean) => void;
}) {
  return (
    <Button
      variant="outline"
      aria-pressed={live}
      onClick={() => onChange(!live)}
      className={cn(
        "h-8 gap-2 px-3 text-[13px] font-normal",
        live ? "text-foreground" : "text-muted-foreground"
      )}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          live ? "live-dot bg-profit" : "bg-muted-foreground"
        )}
      />
      {live ? "Live" : "Paused"}
    </Button>
  );
}

export function RefreshButton({
  onClick,
  loading,
}: {
  onClick: () => void;
  loading: boolean;
}) {
  return (
    <Button
      variant="outline"
      onClick={onClick}
      disabled={loading}
      className="h-8 gap-2 px-3 text-[13px] font-normal text-muted-foreground hover:text-foreground"
    >
      <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
      {loading ? "Refreshing…" : "Refresh"}
    </Button>
  );
}

interface DataControlsProps {
  live: boolean;
  onLiveChange: (live: boolean) => void;
  onRefresh: () => void;
  refreshing: boolean;
  updatedAt: number | null;
}

/** The refresh trio every live page shares: last update, pause, refresh. */
export function DataControls({
  live,
  onLiveChange,
  onRefresh,
  refreshing,
  updatedAt,
}: DataControlsProps) {
  return (
    <div className="flex items-center gap-2">
      <UpdatedAt at={updatedAt} />
      <LiveToggle live={live} onChange={onLiveChange} />
      <RefreshButton onClick={onRefresh} loading={refreshing} />
    </div>
  );
}
