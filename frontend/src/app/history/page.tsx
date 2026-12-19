"use client";

import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { SideChip, Tag } from "@/components/chips";
import { DataControls } from "@/components/data-controls";
import { DashboardLayout } from "@/components/dashboard-layout";
import { PageHeader } from "@/components/page-header";
import {
  EmptyState,
  ErrorState,
  InlineNotice,
  PageLoading,
} from "@/components/page-states";
import { Segmented } from "@/components/segmented";
import { SortHead } from "@/components/sort-head";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getPnlRecords, type PnlRecord } from "@/lib/api";
import { usePolling } from "@/lib/use-polling";
import { compareNumbers, useSortState } from "@/lib/use-sort";
import { cn, formatUsd, formatUtc, pnlClass } from "@/lib/utils";

type Grouping = "day" | "week" | "month";
type SortKey = "time" | "r" | "pnl";

/** Group key for records whose timestamp cannot be parsed. */
const UNKNOWN = "unknown";

const GROUPINGS: ReadonlyArray<{ value: Grouping; label: string }> = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];

/** Ascending comparators; the sort direction is applied on top. */
const COMPARE: Record<SortKey, (a: PnlRecord, b: PnlRecord) => number> = {
  time: (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime(),
  r: (a, b) => compareNumbers(a.net_r, b.net_r),
  pnl: (a, b) => compareNumbers(a.pnl_usd, b.pnl_usd),
};

function groupKey(iso: string, g: Grouping): string {
  if (g === "day") return iso.slice(0, 10);
  if (g === "month") return iso.slice(0, 7);
  // ISO week: Monday-start week label = the Monday's date
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return UNKNOWN;
  const day = (d.getUTCDay() + 6) % 7;
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - day);
  return monday.toISOString().slice(0, 10);
}

function groupLabel(key: string, g: Grouping): string {
  if (key === UNKNOWN) return "Unknown date";
  if (g === "day")
    return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  if (g === "month")
    return new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  const end = new Date(`${key}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  return `Week of ${end.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  })}`;
}

interface Group {
  key: string;
  label: string;
  records: PnlRecord[];
  pnl: number;
  wins: number;
  losses: number;
  /** False when no record carries a USD value (estimated mode). */
  knownUsd: boolean;
}

const signedR = (r: number) => `${r >= 0 ? "+" : ""}${r.toFixed(2)}R`;

export default function HistoryPage() {
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [grouping, setGrouping] = useState<Grouping>("month");
  const [symbol, setSymbol] = useState("all");
  /** null = only the newest group is open. */
  const [expanded, setExpanded] = useState<ReadonlySet<string> | null>(null);
  const { sort, toggle: toggleSort, sorted } = useSortState<SortKey>({ key: "time", dir: "desc" });
  const sortKey = sort.key;

  const { data, error, loading, refreshing, updatedAt, reload } = usePolling(
    getPnlRecords,
    { enabled: autoRefresh }
  );

  const allRecords = useMemo(() => data?.records ?? [], [data]);
  const symbols = useMemo(
    () => Array.from(new Set(allRecords.map((r) => r.symbol))).sort(),
    [allRecords]
  );
  const records = useMemo(
    () => (symbol === "all" ? allRecords : allRecords.filter((r) => r.symbol === symbol)),
    [allRecords, symbol]
  );

  const markets = useMemo(
    () => [
      { value: "all", label: "All markets" },
      ...symbols.map((s) => ({ value: s, label: s })),
    ],
    [symbols]
  );

  const groups = useMemo(() => {
    const map = new Map<string, Group>();
    for (const r of records) {
      const key = groupKey(r.time, grouping);
      let g = map.get(key);
      if (!g) {
        g = { key, label: groupLabel(key, grouping), records: [], pnl: 0, wins: 0, losses: 0, knownUsd: false };
        map.set(key, g);
      }
      g.records.push(r);
      if (r.pnl_usd != null) {
        g.pnl += r.pnl_usd;
        g.knownUsd = true;
        if (r.pnl_usd >= 0) g.wins++;
        else g.losses++;
      }
    }
    // Newest group first, read top-down like a ledger; undated rows go last.
    return Array.from(map.values())
      .sort((a, b) => {
        if (a.key === UNKNOWN) return 1;
        if (b.key === UNKNOWN) return -1;
        return b.key.localeCompare(a.key);
      })
      .map((g) => ({ ...g, records: sorted(g.records, COMPARE[sortKey]) }));
  }, [records, grouping, sortKey, sorted]);

  const open = expanded ?? new Set(groups[0] ? [groups[0].key] : []);
  const allOpen = groups.length > 0 && groups.every((g) => open.has(g.key));

  function toggleGroup(key: string) {
    const next = new Set(open);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setExpanded(next);
  }

  const totals = useMemo(() => {
    let pnl = 0;
    let wins = 0;
    let losses = 0;
    let knownUsd = false;
    for (const r of records) {
      if (r.pnl_usd == null) continue;
      knownUsd = true;
      pnl += r.pnl_usd;
      if (r.pnl_usd >= 0) wins++;
      else losses++;
    }
    return { pnl, wins, losses, count: records.length, knownUsd };
  }, [records]);

  if (loading) {
    return (
      <DashboardLayout>
        <PageLoading title="history" layout="table" />
      </DashboardLayout>
    );
  }

  if (!data) {
    return (
      <DashboardLayout>
        <ErrorState message={error} onRetry={() => void reload()} />
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="space-y-6">
        <PageHeader
          title="History"
          description="Every closed position on the exchange, grouped and newest first. Click a column to sort within a group."
          actions={
            <DataControls
              live={autoRefresh}
              onLiveChange={setAutoRefresh}
              onRefresh={() => void reload()}
              refreshing={refreshing}
              updatedAt={updatedAt}
            />
          }
        />

        {error && (
          <InlineNotice tone="error">
            Refresh failed ({error}). The ledger below is from the last successful load.
          </InlineNotice>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Group by"
            value={grouping}
            options={GROUPINGS}
            onChange={(next) => {
              setGrouping(next);
              setExpanded(null);
            }}
          />
          <Select items={markets} value={symbol} onValueChange={(v) => setSymbol(String(v))}>
            <SelectTrigger aria-label="Market" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {markets.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-[13px] text-muted-foreground">
            <span className="font-mono text-foreground">{totals.count}</span> closes
            {totals.knownUsd && (
              <>
                {" · "}
                <span className={cn("font-mono font-medium", pnlClass(totals.pnl))}>
                  {formatUsd(totals.pnl)}
                </span>
                {" · "}
                {totals.wins}W / {totals.losses}L
              </>
            )}
          </span>
          {groups.length > 1 && (
            <button
              type="button"
              onClick={() =>
                setExpanded(allOpen ? new Set() : new Set(groups.map((g) => g.key)))
              }
              className="ml-auto h-8 rounded-lg px-2 text-[13px] font-medium text-muted-foreground transition-colors ease-soft hover:text-foreground"
            >
              {allOpen ? "Collapse all" : "Expand all"}
            </button>
          )}
        </div>

        {groups.length === 0 ? (
          <EmptyState
            title="No closed positions here"
            hint={
              symbol === "all"
                ? "Closes are recorded here as soon as the bot's stops or targets fill."
                : "This market has no closes yet. Pick another market or show all."
            }
          />
        ) : (
          <div className="space-y-3">
            {groups.map((g) => {
              const isOpen = open.has(g.key);
              return (
                <section key={g.key} className="panel overflow-hidden rounded-2xl">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleGroup(g.key)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors ease-soft hover:bg-muted"
                  >
                    <ChevronDown
                      aria-hidden="true"
                      className={cn(
                        "size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-soft",
                        !isOpen && "-rotate-90"
                      )}
                    />
                    <span className="text-sm font-medium text-foreground">{g.label}</span>
                    <span className="hidden text-xs text-muted-foreground md:inline">
                      {g.records.length} closes · {g.wins}W / {g.losses}L
                    </span>
                    <span
                      className={cn(
                        "ml-auto font-mono text-sm font-medium",
                        g.knownUsd ? pnlClass(g.pnl) : "text-muted-foreground"
                      )}
                    >
                      {g.knownUsd ? formatUsd(g.pnl) : "R only"}
                    </span>
                  </button>

                  {isOpen && (
                    <Table>
                      <TableHeader>
                        <TableRow className="border-t border-border hover:bg-transparent">
                          <TableHead>Market</TableHead>
                          <SortHead
                            label={grouping === "day" ? "Closed, UTC" : "Closed"}
                            sortKey="time"
                            activeKey={sort.key}
                            dir={sort.dir}
                            onSort={toggleSort}
                          />
                          <TableHead className="hidden sm:table-cell">Exit reason</TableHead>
                          <SortHead
                            label="R multiple"
                            sortKey="r"
                            activeKey={sort.key}
                            dir={sort.dir}
                            onSort={toggleSort}
                            align="right"
                            className="hidden sm:table-cell"
                          />
                          <SortHead
                            label="P&L"
                            sortKey="pnl"
                            activeKey={sort.key}
                            dir={sort.dir}
                            onSort={toggleSort}
                            align="right"
                          />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {g.records.map((r) => (
                          <TableRow key={`${r.symbol}-${r.ts}`}>
                            <TableCell>
                              <span className="flex items-center gap-2 font-medium text-foreground">
                                {r.symbol}
                                {r.direction === "BUY" || r.direction === "SELL" ? (
                                  <SideChip side={r.direction} />
                                ) : (
                                  <Tag title="The bot's tracker has no matching trade for this close">
                                    Unmatched
                                  </Tag>
                                )}
                              </span>
                            </TableCell>
                            <TableCell className="font-mono text-muted-foreground">
                              {formatUtc(r.time, grouping !== "day")}
                            </TableCell>
                            <TableCell className="hidden text-muted-foreground sm:table-cell">
                              {r.exit_reason ?? "—"}
                            </TableCell>
                            <TableCell className="hidden text-right font-mono text-muted-foreground sm:table-cell">
                              {r.net_r != null ? signedR(r.net_r) : "—"}
                            </TableCell>
                            <TableCell
                              className={cn(
                                "text-right font-mono font-medium",
                                pnlClass(r.pnl_usd ?? r.net_r)
                              )}
                            >
                              {r.pnl_usd != null
                                ? formatUsd(r.pnl_usd)
                                : r.net_r != null
                                  ? signedR(r.net_r)
                                  : "—"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </section>
              );
            })}
          </div>
        )}

        <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
          Rows come from the exchange&apos;s realized-P&amp;L income stream, which
          excludes commissions and funding, and are shown in UTC. Direction and R
          multiple are joined from the bot&apos;s tracker where a trade matches.
        </p>
      </div>
    </DashboardLayout>
  );
}
