"use client";

import { useMemo, useState } from "react";
import type { DailyPnlPoint } from "@/lib/api";

const MONTH_LABELS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
// rows are Monday-first; only every other weekday gets a label
const WEEKDAY_LABELS = ["Mon", "", "Wed", "", "Fri", "", ""];

const monthLabel = (ym: string) => {
  const [y, mo] = ym.split("-");
  return `${MONTH_LABELS[parseInt(mo, 10) - 1] ?? ym} '${y.slice(2)}`;
};

const fmtUsd = (v: number) =>
  `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(2)}`;

// color intensity relative to the day with the largest |P/L| in the range
const GAIN_SHADES = [
  "rgba(52,211,153,0.35)",
  "rgba(52,211,153,0.55)",
  "rgba(52,211,153,0.8)",
  "#34d399",
];
const LOSS_SHADES = [
  "rgba(248,113,113,0.35)",
  "rgba(248,113,113,0.55)",
  "rgba(248,113,113,0.8)",
  "#f87171",
];
const shadeFor = (pnl: number, maxAbs: number) => {
  if (!maxAbs) return GAIN_SHADES[1];
  const level =
    Math.abs(pnl) / maxAbs > 0.75 ? 3
    : Math.abs(pnl) / maxAbs > 0.5 ? 2
    : Math.abs(pnl) / maxAbs > 0.25 ? 1
    : 0;
  return (pnl >= 0 ? GAIN_SHADES : LOSS_SHADES)[level];
};

const CELL = 14; // px, square
const GAP = 3;

interface Cell {
  date: string; // YYYY-MM-DD (may be padding, no data)
  point?: DailyPnlPoint;
}

interface HoverState {
  x: number;
  y: number;
  cell: Cell;
}

export function PnlHeatmap({ days }: { days: DailyPnlPoint[] }) {
  const [hover, setHover] = useState<HoverState | null>(null);

  // Continuous Monday-aligned calendar grid from the first to the last
  // trading day; empty cells render as faint placeholders.
  const { weeks, monthTotals, stats, maxAbs } = useMemo(() => {
    const byDate = new Map(days.map((d) => [d.date, d]));

    const start = new Date(`${days[0].date}T00:00:00Z`);
    const end = new Date(`${days[days.length - 1].date}T00:00:00Z`);
    // pad back to Monday so week columns align
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));

    const weeks: Cell[][] = [[]];
    const monthTotals = new Map<string, { pnl: number; trades: number }>();
    let total = 0;
    let best = -Infinity;
    let worst = Infinity;
    let maxAbs = 0;

    for (
      let cur = new Date(start);
      cur <= end;
      cur.setUTCDate(cur.getUTCDate() + 1)
    ) {
      const iso = cur.toISOString().slice(0, 10);
      const point = byDate.get(iso);
      const week = weeks[weeks.length - 1];
      week.push({ date: iso, point });
      if (week.length === 7) weeks.push([]);
      if (point) {
        total += point.pnl_usd;
        best = Math.max(best, point.pnl_usd);
        worst = Math.min(worst, point.pnl_usd);
        maxAbs = Math.max(maxAbs, Math.abs(point.pnl_usd));
        const ym = iso.slice(0, 7);
        const m = monthTotals.get(ym) ?? { pnl: 0, trades: 0 };
        m.pnl += point.pnl_usd;
        m.trades += point.trades;
        monthTotals.set(ym, m);
      }
    }
    if (weeks[weeks.length - 1].length === 0) weeks.pop();

    return {
      weeks,
      monthTotals: [...monthTotals.entries()],
      stats: { total, best, worst },
      maxAbs,
    };
  }, [days]);

  // month label sits on the first week column that contains the month's 1st
  const monthAtWeek = useMemo(() => {
    const labels: Record<number, string> = {};
    let last = "";
    weeks.forEach((week, i) => {
      for (const c of week) {
        const ym = c.date.slice(0, 7);
        if (ym !== last) {
          last = ym;
          labels[i] = monthLabel(ym);
          return;
        }
      }
    });
    return labels;
  }, [weeks]);

  return (
    <div>
      <div className="overflow-x-auto pb-1">
        <div className="min-w-max">
          {/* month labels */}
          <div className="flex mb-1.5" style={{ marginLeft: 30 }}>
            {weeks.map((_, i) => (
              <div
                key={i}
                className="text-[10px] text-muted-foreground whitespace-nowrap"
                style={{ width: CELL, marginRight: GAP }}
              >
                {monthAtWeek[i] ?? ""}
              </div>
            ))}
          </div>
          <div className="flex">
            {/* weekday labels */}
            <div className="flex flex-col" style={{ width: 30, marginRight: 6 }}>
              {WEEKDAY_LABELS.map((d, i) => (
                <div
                  key={i}
                  className="text-[9px] leading-none text-muted-foreground"
                  style={{ height: CELL, marginBottom: GAP }}
                >
                  {d}
                </div>
              ))}
            </div>
            {/* day cells */}
            {weeks.map((week, i) => (
              <div key={i} className="flex flex-col">
                {week.map((cell) => (
                  <div
                    key={cell.date}
                    className="rounded-[3px] transition-transform hover:scale-125 hover:ring-1 hover:ring-white/30"
                    style={{
                      width: CELL,
                      height: CELL,
                      marginBottom: GAP,
                      background: cell.point
                        ? shadeFor(cell.point.pnl_usd, maxAbs)
                        : "rgba(255,255,255,0.03)",
                    }}
                    onMouseEnter={(e) =>
                      setHover({ x: e.clientX, y: e.clientY, cell })
                    }
                    onMouseLeave={() => setHover(null)}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* hover tooltip */}
      {hover && (
        <div
          className="fixed z-50 pointer-events-none rounded-xl border border-white/10 bg-[rgba(22,20,16,0.95)] px-3 py-2 text-xs text-[#ece7db]"
          style={{
            left: hover.x,
            top: hover.y - 10,
            transform: "translate(-50%, -100%)",
          }}
        >
          <p className="font-semibold mb-1">{hover.cell.date}</p>
          {hover.cell.point ? (
            <>
              <p
                className={`font-mono font-bold ${
                  hover.cell.point.pnl_usd >= 0
                    ? "text-emerald-400"
                    : "text-red-400"
                }`}
              >
                {fmtUsd(hover.cell.point.pnl_usd)}
              </p>
              <p className="text-muted-foreground mt-0.5">
                {hover.cell.point.trades} trades ·{" "}
                {hover.cell.point.winners}W / {hover.cell.point.losers}L
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">no closed trades</p>
          )}
        </div>
      )}

      {/* month totals + range stats */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-4">
        {monthTotals.map(([ym, m]) => (
          <span
            key={ym}
            className={`font-mono text-xs font-semibold ${
              m.pnl >= 0 ? "text-emerald-400" : "text-red-400"
            }`}
          >
            {monthLabel(ym)}{" "}
            {fmtUsd(Math.round(m.pnl * 100) / 100)}
            <span className="text-muted-foreground font-normal">
              {" "}({m.trades}t)
            </span>
          </span>
        ))}
        {Number.isFinite(stats.best) && (
          <span className="ml-auto text-[11px] text-muted-foreground font-mono">
            best {fmtUsd(stats.best)} · worst {fmtUsd(stats.worst)}
          </span>
        )}
      </div>

      {/* legend */}
      <div className="flex items-center gap-1.5 mt-2 text-[10px] text-muted-foreground">
        <span>loss</span>
        {LOSS_SHADES.map((c, i) => (
          <span
            key={i}
            className="w-2.5 h-2.5 rounded-[2px]"
            style={{ background: c }}
          />
        ))}
        {GAIN_SHADES.map((c, i) => (
          <span
            key={i}
            className="w-2.5 h-2.5 rounded-[2px]"
            style={{ background: c }}
          />
        ))}
        <span>profit</span>
      </div>
    </div>
  );
}
