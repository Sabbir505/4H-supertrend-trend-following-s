"use client";

import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** Long or short, as a compact coloured label. */
export function SideChip({
  side,
  className,
}: {
  side: "BUY" | "SELL";
  className?: string;
}) {
  const buy = side === "BUY";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-semibold",
        buy ? "bg-profit/10 text-profit" : "bg-loss/10 text-loss",
        className
      )}
    >
      {buy ? (
        <ArrowUpRight className="size-3.5" />
      ) : (
        <ArrowDownRight className="size-3.5" />
      )}
      {side}
    </span>
  );
}

/** Signal quality grade A–D; A reads like a gain, D like a loss. */
export function GradeChip({
  grade,
  reason,
  className,
}: {
  grade: string;
  reason?: string | null;
  className?: string;
}) {
  const tone: Record<string, string> = {
    A: "bg-profit/10 text-profit",
    B: "bg-grade-b/10 text-grade-b",
    C: "bg-grade-c/10 text-grade-c",
    D: "bg-loss/10 text-loss",
  };
  return (
    <span
      title={reason ?? undefined}
      className={cn(
        "inline-flex size-5 items-center justify-center rounded-md text-xs font-semibold",
        tone[grade] ?? "bg-muted text-muted-foreground",
        className
      )}
    >
      {grade}
    </span>
  );
}

/** Neutral tag for a secondary attribute (strategy, interval, source). */
export function Tag({
  children,
  className,
  title,
}: {
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-xs text-muted-foreground",
        className
      )}
    >
      {children}
    </span>
  );
}
