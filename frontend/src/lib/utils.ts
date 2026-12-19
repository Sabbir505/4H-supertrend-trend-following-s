import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Decimal places a price is shown with.
 * Small coins keep their significant digits instead of rounding to zero.
 */
export function priceDecimals(price: number): number {
  const abs = Math.abs(price);
  if (abs >= 1) return 2;
  if (abs >= 0.01) return 4;
  if (abs >= 0.0001) return 6;
  // Sub-micro prices (PEPE-class tokens) need the full 8 decimals to show
  // any significant figures at all.
  return 8;
}

/**
 * Format a price value for display.
 * Uses locale-aware formatting for large numbers, fixed decimals for small.
 */
export function formatPrice(price: number): string {
  if (!Number.isFinite(price)) return "—";
  const abs = Math.abs(price);
  if (abs >= 1) return price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return price.toFixed(priceDecimals(price));
}

/** Compact volume/magnitude formatting: 29.9K, 1.2M, 3.4B. */
export function formatCompact(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return n.toFixed(2);
}

/** Signed USD for P&L: +$12.30 / -$4.00. Null renders as an em dash. */
export function formatUsd(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value >= 0 ? "+" : "-"}$${Math.abs(value).toFixed(digits)}`;
}

/** Unsigned USD for balances (a level, not a change): $84.36. */
export function formatBalance(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `$${Math.abs(value).toFixed(digits)}`;
}

/** Text colour class for a P&L value; neutral when the value is unknown. */
export function pnlClass(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "text-muted-foreground";
  return value >= 0 ? "text-profit" : "text-loss";
}

/**
 * Format an ISO timestamp to a readable local string.
 */
export function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

/** UTC date and/or time for exchange records, which are grouped by UTC periods. */
export function formatUtc(iso: string, withDate = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return withDate
    ? date.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: "UTC",
      })
    : date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
}

/** Clock time only, for rows that already sit under a date heading. */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
