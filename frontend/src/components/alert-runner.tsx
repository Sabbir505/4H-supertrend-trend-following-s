"use client";

import { useEffect, useRef, useState } from "react";
import { BellRing, X } from "lucide-react";
import { getPrices } from "@/lib/api";
import { crossedLevel, useAlerts } from "@/lib/alerts";
import { playAlertSound, primeAudio } from "@/lib/sound";

interface Fired {
  key: string;
  symbol: string;
  price: number;
}

const POLL_MS = 20000;

/**
 * Watches armed price alerts for the whole app.
 *
 * One poll covers every symbol that has an alert, so a dozen armed levels cost
 * the same single request as one. Mounted once in the dashboard layout, which
 * means alerts keep working while the reader is on any page.
 */
export function AlertRunner() {
  const { alerts, update } = useAlerts();
  const [fired, setFired] = useState<Fired[]>([]);
  const lastPrices = useRef<Map<string, number>>(new Map());
  const alertsRef = useRef(alerts);

  useEffect(() => {
    alertsRef.current = alerts;
  }, [alerts]);

  // A signature, not the array: the poll should restart only when the set of
  // armed levels actually changes, not on every render.
  const armedKey = alerts
    .filter((a) => !a.triggeredAt)
    .map((a) => `${a.id}:${a.symbol}:${a.price}`)
    .join("|");

  // Browsers gate audio behind a gesture, so unlock the context on first input.
  useEffect(() => {
    const prime = () => primeAudio();
    window.addEventListener("pointerdown", prime, { once: true });
    window.addEventListener("keydown", prime, { once: true });
    return () => {
      window.removeEventListener("pointerdown", prime);
      window.removeEventListener("keydown", prime);
    };
  }, []);

  useEffect(() => {
    if (!armedKey) return;
    let cancelled = false;

    const tick = async () => {
      const armed = alertsRef.current.filter((a) => !a.triggeredAt);
      if (armed.length === 0) return;
      const symbols = [...new Set(armed.map((a) => a.symbol))];

      try {
        const prices = await getPrices(symbols);
        if (cancelled) return;

        for (const alert of armed) {
          const current = prices[alert.symbol];
          if (current == null) continue;
          const previous = lastPrices.current.get(alert.symbol) ?? null;
          if (!crossedLevel(alert, previous, current)) continue;

          update(alert.id, { triggeredAt: Date.now() });
          void playAlertSound();

          const key = `${alert.id}-${Date.now()}`;
          setFired((prev) =>
            [{ key, symbol: alert.symbol, price: alert.price }, ...prev].slice(0, 4)
          );
          window.setTimeout(() => {
            setFired((prev) => prev.filter((item) => item.key !== key));
          }, 12000);
        }

        for (const symbol of symbols) {
          const price = prices[symbol];
          if (price != null) lastPrices.current.set(symbol, price);
        }
      } catch {
        // Network hiccup - the next tick retries.
      }
    };

    void tick();
    const id = window.setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [armedKey, update]);

  if (fired.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-[60] flex w-72 flex-col gap-2">
      {fired.map((item) => (
        <div
          key={item.key}
          className="flex items-start gap-3 rounded-xl border border-[#d9a441]/40 bg-[#14120e]/95 p-3 shadow-2xl backdrop-blur"
        >
          <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-[#d9a441]" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-foreground">{item.symbol} alert</p>
            <p className="font-mono text-[11px] text-[#d9a441]">
              price reached {item.price}
            </p>
          </div>
          <button
            onClick={() =>
              setFired((prev) => prev.filter((entry) => entry.key !== item.key))
            }
            aria-label="Dismiss alert"
            className="rounded p-1 text-muted-foreground hover:text-foreground"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  );
}
