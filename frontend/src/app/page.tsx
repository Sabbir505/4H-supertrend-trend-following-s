"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Zap } from "lucide-react";

/** Shown for a beat while the router moves to the dashboard. */
export default function HomePage() {
  const router = useRouter();

  useEffect(() => {
    router.replace("/dashboard");
  }, [router]);

  return (
    <div className="flex min-h-dvh items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <span className="flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <Zap className="size-5" strokeWidth={2.5} />
        </span>
        <p className="font-display text-xl text-foreground">TradeEdge</p>
        <p className="text-sm text-muted-foreground" role="status">
          Opening the desk…
        </p>
      </div>
    </div>
  );
}
