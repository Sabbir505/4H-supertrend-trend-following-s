"use client";

const BRASS = "#d9a441";

/**
 * Brass ring spinner for data-loading states — pairs with a one-line label
 * so the page explains what it is waiting for instead of showing blank glass.
 */
export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-20">
      <div className="relative w-9 h-9">
        <div className="absolute inset-0 rounded-full border-2 border-white/10" />
        <div
          className="absolute inset-0 rounded-full border-2 border-t-transparent animate-spin"
          style={{ borderColor: `${BRASS} transparent transparent transparent` }}
        />
      </div>
      {label && (
        <p className="text-xs text-muted-foreground animate-pulse">{label}</p>
      )}
    </div>
  );
}
