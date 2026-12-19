"use client";

import type { ReactNode } from "react";
import {
  CircleAlert,
  CloudOff,
  Info,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Placeholder block shown while a page's first load is in flight. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("animate-pulse rounded-lg bg-accent", className)} />;
}

interface PageLoadingProps {
  /** Page name read out to screen readers. */
  title: string;
  layout?: "stats" | "chart" | "table";
}

/** Skeleton shaped like the page it stands in for, so nothing jumps on load. */
export function PageLoading({ title, layout = "stats" }: PageLoadingProps) {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className="space-y-6">
      <span className="sr-only">Loading {title}…</span>
      <div className="space-y-2.5" aria-hidden="true">
        <Skeleton className="h-8 w-44" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      {layout === "stats" && (
        <div
          className="grid grid-cols-2 gap-4 xl:grid-cols-4"
          aria-hidden="true"
        >
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      )}
      <Skeleton className={layout === "chart" ? "h-[60vh]" : "h-72"} />
    </div>
  );
}

interface ErrorStateProps {
  title?: string;
  message: string | null;
  onRetry?: () => void;
}

/** Full-page failure with a way forward. */
export function ErrorState({
  title = "Couldn’t load this page",
  message,
  onRetry,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className="panel flex flex-col items-center gap-3 rounded-2xl px-6 py-14 text-center"
    >
      <div className="flex size-10 items-center justify-center rounded-full bg-loss/10 text-loss">
        <CloudOff className="size-5" />
      </div>
      <div className="max-w-md">
        <p className="text-base font-semibold text-foreground">{title}</p>
        <p className="mt-1 break-words text-sm text-muted-foreground">
          {message ?? "The trading engine did not answer."}
        </p>
      </div>
      {onRetry && (
        <Button variant="outline" onClick={onRetry} className="mt-1 text-[13px]">
          <RefreshCw className="size-3.5" />
          Retry
        </Button>
      )}
    </div>
  );
}

interface InlineNoticeProps {
  tone?: "warning" | "error" | "info";
  children: ReactNode;
}

/** A problem worth knowing about that must not take the rest of the page down. */
export function InlineNotice({ tone = "warning", children }: InlineNoticeProps) {
  const icon =
    tone === "error" ? (
      <CircleAlert className="size-4 shrink-0 text-loss" />
    ) : tone === "warning" ? (
      <TriangleAlert className="size-4 shrink-0 text-grade-c" />
    ) : (
      <Info className="size-4 shrink-0 text-muted-foreground" />
    );
  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-[13px] leading-snug text-foreground",
        tone === "error" ? "border-loss/25 bg-loss/5" : "border-border bg-muted"
      )}
    >
      {icon}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

interface EmptyStateProps {
  title: string;
  /** Why it's empty or what to do next. */
  hint?: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ title, hint, action }: EmptyStateProps) {
  return (
    <div className="panel rounded-2xl px-6 py-12 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      {hint && (
        <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}
