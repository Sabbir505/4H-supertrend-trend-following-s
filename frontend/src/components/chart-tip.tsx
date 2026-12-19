"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface TipRow {
  name: string;
  value: string;
  tone?: string;
  swatch?: string;
}

/** Plain two-column tooltip shared by the Recharts charts. */
export function ChartTip({ title, rows }: { title: ReactNode; rows: TipRow[] }) {
  return (
    <div className="popover-surface min-w-40 rounded-lg px-3 py-2 text-xs">
      <p className="mb-1 text-muted-foreground">{title}</p>
      {rows.map((row) => (
        <p key={row.name} className="flex items-center justify-between gap-4 leading-5">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            {row.swatch && (
              <span
                aria-hidden="true"
                className="size-2 rounded-full"
                style={{ background: row.swatch }}
              />
            )}
            {row.name}
          </span>
          <span
            className={cn("font-mono font-medium text-foreground", row.tone)}
          >
            {row.value}
          </span>
        </p>
      ))}
    </div>
  );
}

/** Axis text style for the Recharts charts. */
export const AXIS_TICK = { fontSize: 12, fill: "var(--muted-foreground)" } as const;
