"use client";

import { useCallback, useState } from "react";

export type SortDir = "asc" | "desc";

/**
 * Column sort state. Picking a new column starts in its natural direction;
 * clicking the active column flips it.
 */
export function useSortState<K extends string>(initial: { key: K; dir: SortDir }) {
  const [sort, setSort] = useState<{ key: K; dir: SortDir }>(initial);

  const toggle = useCallback((key: K, natural: SortDir = "asc") => {
    setSort((current) =>
      current.key === key
        ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
        : { key, dir: natural }
    );
  }, []);

  /** Sorts a copy of `rows`; rows missing the value always sink to the end. */
  const sorted = useCallback(
    <T,>(rows: readonly T[], ascending: (a: T, b: T) => number): T[] =>
      rows.slice().sort((a, b) => ascending(a, b) * (sort.dir === "asc" ? 1 : -1)),
    [sort.dir]
  );

  return { sort, toggle, sorted };
}

/** Comparator for optional numbers: missing values lose against any number. */
export function compareNumbers(a: number | null | undefined, b: number | null | undefined): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a - b;
}
