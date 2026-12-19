"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  FlaskConical,
  History,
  LayoutDashboard,
  Moon,
  PanelLeft,
  Radio,
  Sun,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useSidebarState } from "@/components/sidebar-state";
import { RelativeTime } from "@/components/data-controls";
import { SoundToggle } from "@/components/sound-toggle";
import { getHealth, Health } from "@/lib/api";

const navItems = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/signals", label: "Signals", icon: Radio },
  { href: "/monitor", label: "Monitor", icon: Eye },
  { href: "/positions", label: "Positions", icon: Wallet },
  { href: "/history", label: "History", icon: History },
  { href: "/backtest", label: "Backtest", icon: FlaskConical },
];

/** Shared row style for nav links and the controls under them. */
const ROW =
  "flex h-9 w-full items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors ease-soft";

/** Light/dark switch; shows the theme it will switch *to*. */
function ThemeToggle({
  collapsed = false,
  iconOnly = false,
}: {
  collapsed?: boolean;
  iconOnly?: boolean;
}) {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  // `theme` from next-themes is only known on the client, so the label
  // must wait for mount to avoid a hydration mismatch.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      className={cn(
        ROW,
        "text-sidebar-foreground hover:bg-sidebar-accent hover:text-foreground",
        iconOnly && "w-auto justify-center px-0",
        collapsed && !iconOnly && "lg:justify-center lg:px-0"
      )}
    >
      <Sun className="hidden size-[18px] shrink-0 dark:block" />
      <Moon className="size-[18px] shrink-0 dark:hidden" />
      {!iconOnly && (
        <span className={cn(collapsed && "lg:hidden")}>
          {!mounted ? "Theme" : next === "light" ? "Light theme" : "Dark theme"}
        </span>
      )}
    </button>
  );
}

/** Compact bar for screens where the sidebar lives in a drawer. */
export function MobileTopbar() {
  const { openMobile } = useSidebarState();
  return (
    <div className="sticky top-0 z-30 flex h-12 items-center gap-1 border-b border-border bg-background/90 px-3 backdrop-blur lg:hidden">
      <button
        type="button"
        onClick={openMobile}
        aria-label="Open menu"
        className="flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors ease-soft hover:bg-accent hover:text-foreground"
      >
        <PanelLeft className="size-5" />
      </button>
      <Link
        href="/dashboard"
        prefetch={false}
        className="font-display text-lg leading-none text-foreground"
      >
        TradeEdge
      </Link>
      <div className="ml-auto flex items-center gap-0.5">
        <SoundToggle iconOnly />
        <ThemeToggle iconOnly />
      </div>
    </div>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const { collapsed, toggle, mobileOpen, closeMobile, forceDrawer } = useSidebarState();
  /** Collapsed rail only exists on the docked sidebar, never in the drawer. */
  const rail = !forceDrawer && collapsed;
  const [health, setHealth] = useState<Health | null>(null);
  const [healthPending, setHealthPending] = useState(true);

  // Navigating from the drawer should reveal the page it opened.
  useEffect(() => {
    closeMobile();
  }, [pathname, closeMobile]);

  // Open drawer: dim the page behind a scrim and let Escape close it.
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMobile();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileOpen, closeMobile]);

  // Scanner heartbeat drives the status row instead of a hardcoded state.
  useEffect(() => {
    let alive = true;
    const poll = () =>
      getHealth()
        .then((h) => {
          if (alive) {
            setHealth(h);
            setHealthPending(false);
          }
        })
        .catch(() => {
          if (alive) {
            setHealth(null);
            setHealthPending(false);
          }
        });
    poll();
    const interval = setInterval(poll, 60_000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, []);

  const stale = health ? health.scan_stale : false;
  const lastScan = health?.last_scan ?? null;
  const scannerLabel = healthPending
    ? "Checking scanner…"
    : stale || !health
      ? "Scanner stale"
      : "Scanner live";
  const scannerDot = healthPending
    ? "bg-muted-foreground"
    : stale || !health
      ? "bg-loss"
      : "bg-profit";

  /** Labels only disappear on the narrow desktop rail, never in the drawer. */
  const railHide = rail ? "lg:hidden" : undefined;

  return (
    <>
      {mobileOpen && (
        <button
          type="button"
          aria-label="Close menu"
          onClick={closeMobile}
          className={cn("fixed inset-0 z-40 bg-black/60", !forceDrawer && "lg:hidden")}
        />
      )}

      <aside
        aria-label="Primary navigation"
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-[272px] flex-col border-r border-sidebar-border bg-sidebar",
          "transition-[transform,width] duration-200 ease-soft",
          !forceDrawer && "lg:z-30 lg:translate-x-0",
          !forceDrawer && (collapsed ? "lg:w-16" : "lg:w-[248px]"),
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        {/* Wordmark */}
        <div
          className={cn(
            "flex h-12 shrink-0 items-center gap-2.5 border-b border-sidebar-border",
            rail ? "lg:justify-center lg:px-0" : "px-4"
          )}
        >
          <Link
            href="/dashboard"
            prefetch={false}
            aria-label="TradeEdge dashboard"
            className="flex min-w-0 items-center gap-2.5 rounded-lg"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Zap className="size-4" strokeWidth={2.5} />
            </span>
            <span
              className={cn(
                "truncate font-display text-lg leading-none text-foreground",
                railHide
              )}
            >
              TradeEdge
            </span>
          </Link>
          <button
            type="button"
            onClick={closeMobile}
            aria-label="Close menu"
            className={cn(
              "ml-auto flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors ease-soft hover:bg-sidebar-accent hover:text-foreground",
              !forceDrawer && "lg:hidden"
            )}
          >
            <X className="size-4" />
          </button>
          <button
            type="button"
            onClick={toggle}
            aria-label={rail ? "Expand sidebar" : "Collapse sidebar"}
            title={rail ? "Expand sidebar" : "Collapse sidebar"}
            className={cn(
              "hidden shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors ease-soft hover:bg-sidebar-accent hover:text-foreground",
              !forceDrawer && "lg:flex",
              rail ? "size-8" : "ml-auto size-8"
            )}
          >
            {rail ? (
              <ChevronRight className="size-4" />
            ) : (
              <ChevronLeft className="size-4" />
            )}
          </button>
        </div>

        {/* Navigation */}
        <nav className="flex-1 overflow-y-auto p-3">
          <ul className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = pathname === item.href;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    prefetch={false}
                    aria-current={isActive ? "page" : undefined}
                    title={rail ? item.label : undefined}
                    className={cn(
                      ROW,
                      rail && "lg:justify-center lg:px-0",
                      isActive
                        ? "bg-sidebar-accent text-foreground"
                        : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-foreground"
                    )}
                  >
                    <Icon
                      className={cn(
                        "size-[18px] shrink-0",
                        isActive ? "text-primary" : undefined
                      )}
                    />
                    <span className={railHide}>{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* Controls */}
        <div className="shrink-0 space-y-0.5 border-t border-sidebar-border p-3">
          <SoundToggle collapsed={rail} />
          <ThemeToggle collapsed={rail} />
          <div
            title={scannerLabel}
            className={cn(ROW, rail && "lg:justify-center lg:px-0")}
          >
            <span className="relative flex size-[18px] shrink-0 items-center justify-center">
              {!stale && health && (
                <span
                  aria-hidden="true"
                  className="live-dot absolute size-2 rounded-full bg-profit"
                />
              )}
              <span
                role="img"
                aria-label={scannerLabel}
                className={cn("relative size-2 rounded-full", scannerDot)}
              />
            </span>
            <span
              className={cn("truncate text-foreground", railHide)}
            >
              {scannerLabel}
            </span>
            <span
              className={cn(
                "ml-auto text-xs font-normal text-muted-foreground",
                railHide
              )}
            >
              {lastScan ? <RelativeTime at={lastScan} /> : "no data"}
            </span>
          </div>
        </div>
      </aside>
    </>
  );
}
