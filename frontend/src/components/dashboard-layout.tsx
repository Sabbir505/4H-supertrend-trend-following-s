"use client";

import { ReactNode, useEffect } from "react";
import Link from "next/link";
import { PanelLeft } from "lucide-react";
import { AlertRunner } from "@/components/alert-runner";
import { MobileTopbar, Sidebar } from "@/components/sidebar";
import { useSidebarState } from "@/components/sidebar-state";
import { cn } from "@/lib/utils";

export function DashboardLayout({ children }: { children: ReactNode }) {
  const { collapsed } = useSidebarState();

  return (
    <div className="min-h-dvh text-foreground">
      <MobileTopbar />
      <Sidebar />
      <main
        className={cn(
          // Below lg the 48px mobile top bar sits above main, so main only
          // fills the rest of the screen (no stray page scroll). The 2xl step
          // sets top/right/bottom only — a full `2xl:p-8` would beat the
          // sidebar offset below and slide the page under the fixed sidebar.
          // .fill-viewport mirrors the paddings here.
          "min-h-[calc(100dvh-3rem)] p-4 transition-[padding] duration-200 ease-soft sm:p-6 lg:min-h-dvh 2xl:pr-8 2xl:pb-8 2xl:pt-8",
          collapsed ? "lg:pl-16" : "lg:pl-[248px]"
        )}
      >
        <div className="mx-auto w-full max-w-(--content-max)">{children}</div>
        <AlertRunner />
      </main>
    </div>
  );
}

/**
 * Full-bleed shell for the Monitor: the chart owns the window edge to edge.
 * Navigation moves into a drawer opened from the slim strip at the top, so no
 * sidebar or page padding takes space away from the chart.
 */
export function BleedLayout({ children }: { children: ReactNode }) {
  const { openMobile, setForceDrawer } = useSidebarState();

  useEffect(() => {
    setForceDrawer(true);
    return () => setForceDrawer(false);
  }, [setForceDrawer]);

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <Sidebar />
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-2 sm:px-3">
        <button
          type="button"
          onClick={openMobile}
          aria-label="Open menu"
          className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors ease-soft hover:bg-accent hover:text-foreground"
        >
          <PanelLeft className="size-4" />
        </button>
        <Link
          href="/dashboard"
          prefetch={false}
          className="font-display text-lg leading-none text-foreground"
        >
          TradeEdge
        </Link>
        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />
        <span className="text-[13px] font-medium text-foreground">Monitor</span>
        <span className="hidden text-xs text-muted-foreground sm:inline">
          arrow keys switch coins
        </span>
      </div>
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  );
}
