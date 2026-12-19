"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { DailyPnlPoint } from "@/lib/api";
import { cn, formatUsd } from "@/lib/utils";

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
/** Monday-first; every other weekday gets a label. */
const WEEKDAYS = ["Mon", "", "Wed", "", "Fri", "", ""];
/** A month label overflows its narrow column to the right, so two labels
    need this many columns between them. */
const LABEL_GAP = 4;
const GAP = 3;
const LABEL_WIDTH = 34;
const CELL_MIN = 14;
const CELL_MAX = 44;
/** Cells aim for this size; whole weeks are added until the row is full. */
const CELL_TARGET = 36;
const MIN_WEEKS = 8;
/** Strength steps, weakest to strongest, as an opacity of the P&L colour. */
const OPACITY = [35, 55, 80, 100];
/** Height reserved while the container is being measured, so nothing jumps. */
const UNMEASURED_HEIGHT = 24 + 7 * (CELL_TARGET + GAP) + 40;

interface Cell {
  date: string; // YYYY-MM-DD (padding or a future day, no data)
  point?: DailyPnlPoint;
}

interface Hover {
  x: number;
  y: number;
  cell: Cell;
}

const shade = (pnl: number, maxAbs: number) => {
  const share = maxAbs ? Math.abs(pnl) / maxAbs : 0;
  const opacity = OPACITY[share > 0.75 ? 3 : share > 0.5 ? 2 : share > 0.25 ? 1 : 0];
  const color = pnl >= 0 ? "var(--profit)" : "var(--loss)";
  return `color-mix(in oklab, ${color} ${opacity}%, transparent)`;
};

const cellLabel = (cell: Cell) =>
  cell.point
    ? `${cell.date}: ${formatUsd(cell.point.pnl_usd)}, ${cell.point.trades} trades, ${cell.point.winners} wins, ${cell.point.losers} losses`
    : `${cell.date}: no closed trades`;

/**
 * One label per month, placed on the week that contains its first day.
 * Where two would collide the later one wins: it names most of the grid.
 */
function monthLabels(weeks: Cell[][]): Record<number, string> {
  const labels: Record<number, string> = {};
  const candidates: Array<[number, string]> = [];
  let lastMonth = "";
  weeks.forEach((week, i) => {
    const ym = week[0].date.slice(0, 7);
    if (ym === lastMonth) return;
    lastMonth = ym;
    candidates.push([i, `${MONTHS[Number(ym.slice(5)) - 1] ?? ym} ’${ym.slice(2, 4)}`]);
  });
  let keptAt = Infinity;
  for (let c = candidates.length - 1; c >= 0; c--) {
    const [col, label] = candidates[c];
    if (keptAt - col < LABEL_GAP) continue;
    keptAt = col;
    labels[col] = label;
  }
  return labels;
}

export function PnlHeatmap({ days }: { days: DailyPnlPoint[] }) {
  const [hover, setHover] = useState<Hover | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  // Cells size to the card so the grid fills it without growing huge on
  // wide screens or overflowing on phones.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Continuous Monday-aligned calendar grid from the first to the last
  // trading day; days without a close render as faint placeholders.
  const grid = useMemo(() => {
    if (days.length === 0) return null;
    const byDate = new Map(days.map((d) => [d.date, d] as const));
    const start = new Date(`${days[0].date}T00:00:00Z`);
    const end = new Date(`${days[days.length - 1].date}T00:00:00Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
      return null;
    }
    // pad back to Monday so week columns align
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));

    const weeks: Cell[][] = [[]];
    let maxAbs = 0;
    for (let cur = new Date(start); cur <= end; cur.setUTCDate(cur.getUTCDate() + 1)) {
      const date = cur.toISOString().slice(0, 10);
      const point = byDate.get(date);
      const week = weeks[weeks.length - 1];
      week.push({ date, point });
      if (week.length === 7) weeks.push([]);
      if (point) maxAbs = Math.max(maxAbs, Math.abs(point.pnl_usd));
    }
    if (weeks[weeks.length - 1].length === 0) weeks.pop();
    return { weeks, maxAbs };
  }, [days]);

  if (!grid) {
    return (
      <p className="text-sm text-muted-foreground">
        The engine returned no daily P&amp;L for this period.
      </p>
    );
  }

  // Newest weeks fill the card: as many as fit at roughly the target cell
  // size, never fewer than MIN_WEEKS and never more than the data holds.
  const fitWeeks = Math.floor((width - LABEL_WIDTH + GAP) / (CELL_TARGET + GAP));
  const weekCount = Math.max(MIN_WEEKS, Math.min(grid.weeks.length, fitWeeks));
  const weeks = grid.weeks.slice(-weekCount);
  const cell = Math.max(
    CELL_MIN,
    Math.min(
      CELL_MAX,
      Math.floor((width - LABEL_WIDTH - GAP * (weeks.length - 1)) / weeks.length)
    )
  );
  const labels = monthLabels(weeks);
  // Totals describe what is on screen, which may be fewer weeks than the data.
  const visible = weeks
    .flat()
    .filter((c) => c.point)
    .map((c) => c.point!.pnl_usd);
  const total = visible.reduce((sum, pnl) => sum + pnl, 0);

  const show = (cell: Cell, x: number, y: number) => setHover({ x, y, cell });

  return (
    <div ref={wrap} style={width === 0 ? { height: UNMEASURED_HEIGHT } : undefined}>
      {width > 0 && (
        <>
          {/* month labels */}
          <div className="flex" style={{ paddingLeft: LABEL_WIDTH + GAP }}>
            {weeks.map((_, i) => (
              <div key={i} className="relative shrink-0" style={{ width: cell + GAP }}>
                {labels[i] && (
                  <span className="absolute top-0 left-0 whitespace-nowrap text-xs text-muted-foreground">
                    {labels[i]}
                  </span>
                )}
              </div>
            ))}
          </div>

          <div className="mt-1.5 flex" style={{ gap: GAP }}>
            {/* weekday labels */}
            <div
              aria-hidden="true"
              className="flex shrink-0 flex-col"
              style={{ width: LABEL_WIDTH, gap: GAP }}
            >
              {WEEKDAYS.map((day, i) => (
                <div
                  key={i}
                  className="flex items-center text-xs text-muted-foreground"
                  style={{ height: cell }}
                >
                  {day}
                </div>
              ))}
            </div>

            {/* day cells */}
            {weeks.map((week, i) => (
              <div key={i} className="flex shrink-0 flex-col" style={{ width: cell, gap: GAP }}>
                {week.map((c) => (
                  <div
                    key={c.date}
                    role="img"
                    tabIndex={0}
                    aria-label={cellLabel(c)}
                    style={{
                      width: cell,
                      height: cell,
                      background: c.point ? shade(c.point.pnl_usd, grid.maxAbs) : "var(--muted)",
                    }}
                    className={cn(
                      "rounded outline-none transition-[filter] duration-100 focus-visible:ring-2 focus-visible:ring-ring",
                      c.point && "hover:brightness-125"
                    )}
                    onMouseEnter={(event) => show(c, event.clientX, event.clientY)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      show(c, rect.left + rect.width / 2, rect.top);
                    }}
                    onBlur={() => setHover(null)}
                  />
                ))}
              </div>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2">
            <p className="text-[13px] text-muted-foreground">
              <span className={cn("font-mono font-medium", total >= 0 ? "text-profit" : "text-loss")}>
                {formatUsd(total)}
              </span>{" "}
              over the last {weeks.length} week{weeks.length === 1 ? "" : "s"}
              {visible.length > 0 && (
                <>
                  {" "}
                  · best day <span className="font-mono text-profit">{formatUsd(Math.max(...visible))}</span>
                  {" "}
                  · worst day <span className="font-mono text-loss">{formatUsd(Math.min(...visible))}</span>
                </>
              )}
            </p>
            <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground" aria-hidden="true">
              <span className="mr-1">Loss</span>
              {OPACITY.map((opacity) => (
                <span
                  key={opacity}
                  className="size-2.5 rounded-[2px]"
                  style={{ background: `color-mix(in oklab, var(--loss) ${opacity}%, transparent)` }}
                />
              ))}
              {OPACITY.map((opacity) => (
                <span
                  key={opacity}
                  className="size-2.5 rounded-[2px]"
                  style={{ background: `color-mix(in oklab, var(--profit) ${opacity}%, transparent)` }}
                />
              ))}
              <span className="ml-1">Profit</span>
            </div>
          </div>
        </>
      )}

      {/* tooltip — kept inside the viewport */}
      {hover && (
        <div
          className="popover-surface pointer-events-none fixed z-50 rounded-lg px-3 py-2 text-xs"
          style={{
            left: Math.min(Math.max(hover.x, 120), window.innerWidth - 120),
            top: hover.y - 8,
            transform: "translate(-50%, -100%)",
          }}
        >
          <p className="font-medium text-foreground">{hover.cell.date}</p>
          {hover.cell.point ? (
            <>
              <p
                className={cn(
                  "mt-0.5 font-mono text-sm font-medium",
                  hover.cell.point.pnl_usd >= 0 ? "text-profit" : "text-loss"
                )}
              >
                {formatUsd(hover.cell.point.pnl_usd)}
              </p>
              <p className="text-muted-foreground">
                {hover.cell.point.trades} trades · {hover.cell.point.winners}W / {hover.cell.point.losers}L
              </p>
            </>
          ) : (
            <p className="mt-0.5 text-muted-foreground">No closed trades</p>
          )}
        </div>
      )}
    </div>
  );
}
