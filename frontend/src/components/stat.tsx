"use client";

import { Children, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Tile in a stat strip: label, figure, optional note. */
export function Stat({
  label,
  value,
  tone,
  note,
}: {
  label: string;
  value: ReactNode;
  tone?: string;
  note?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className="label truncate">{label}</p>
      <p
        className={cn(
          "mt-1.5 truncate font-mono text-[28px] leading-none font-medium text-foreground",
          tone
        )}
      >
        {value}
      </p>
      {note && <p className="mt-1.5 text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

/**
 * Stat tiles in one card, two across on phones and `cols` across on desktop,
 * with a hairline before every tile but the first in its row.
 */
export function StatGrid({
  cols = 4,
  className,
  children,
}: {
  cols?: 2 | 4;
  className?: string;
  children: ReactNode;
}) {
  const items = Children.toArray(children);
  return (
    <div
      className={cn(
        "panel grid grid-cols-2 gap-6 rounded-2xl p-5",
        cols === 2 ? "xl:grid-cols-2" : "xl:grid-cols-4",
        className
      )}
    >
      {items.map((child, i) => (
        <div
          key={i}
          className={cn(
            "min-w-0",
            i % 2 === 1 && "border-l border-border pl-6",
            cols === 4 && i > 0 && i % 4 !== 0 && "xl:border-l xl:pl-6"
          )}
        >
          {child}
        </div>
      ))}
    </div>
  );
}
