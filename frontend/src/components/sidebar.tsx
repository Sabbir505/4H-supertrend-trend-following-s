"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import {
  LayoutDashboard,
  ChevronLeft,
  ChevronRight,
  Sun,
  Moon,
  Zap,
  FlaskConical,
  Wallet,
  History,
  Radio,
  Eye,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useSidebarState } from "@/components/sidebar-state";
import { SoundToggle } from "@/components/sound-toggle";
import { getHealth, Health } from "@/lib/api";

const navSections = [
  {
    label: "Desk",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
      { href: "/signals", label: "Signals", icon: Radio },
      { href: "/monitor", label: "Monitor", icon: Eye },
      { href: "/positions", label: "Positions", icon: Wallet },
      { href: "/history", label: "History", icon: History },
      { href: "/backtest", label: "Backtest", icon: FlaskConical },
    ],
  },
];

export function Sidebar() {
  const pathname = usePathname();
  const { collapsed, toggle } = useSidebarState();
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [healthPending, setHealthPending] = useState(true);

  useEffect(() => {
    // Hydration guard for the theme label: `theme` from next-themes is only
    // known on the client, so mount must flip state after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  // Scanner heartbeat drives the status pill instead of a hardcoded state.
  useEffect(() => {
    let alive = true;
    const poll = () =>
      getHealth()
        .then((h) => {
          if (alive) { setHealth(h); setHealthPending(false); }
        })
        .catch(() => { if (alive) { setHealth(null); setHealthPending(false); } });
    poll();
    const interval = setInterval(poll, 60_000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, []);

  const stale = health ? health.scan_stale : false;
  const scanAgeMin = health?.last_scan
    ? Math.floor((Date.now() - new Date(health.last_scan).getTime()) / 60000)
    : null;

  const toggleCollapse = toggle;

  return (
    <aside
      className={cn(
        "fixed left-0 top-0 h-screen flex flex-col z-50 transition-all duration-300",
        "backdrop-blur-2xl",
        "border-r border-sidebar-border",
        "bg-sidebar/80",
        "shadow-[0_8px_32px_rgba(10,8,4,0.35),inset_1px_0_0_rgba(255,252,245,0.03)]",
        collapsed ? "w-[72px]" : "w-[260px]"
      )}
    >
      {/* Logo */}
      <div
        className={cn(
          "flex items-center border-b border-sidebar-border shrink-0 relative",
          collapsed ? "px-3 py-5 justify-center" : "px-5 py-5 gap-3"
        )}
      >
        <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#d9a441] to-[#a87718] flex items-center justify-center shrink-0 shadow-[0_0_20px_rgba(217,164,65,0.35)]">
          <Zap className="w-4.5 h-4.5 text-[#191307]" strokeWidth={2.5} />
        </div>
        {!collapsed && (
          <div className="flex-1 min-w-0">
            <span
              className="text-[17px] text-foreground block leading-tight tracking-tight"
              style={{ fontFamily: "var(--font-display), serif" }}
            >
              TradeEdge
            </span>
            <span className="eyebrow block leading-tight mt-0.5">
              Trading Desk
            </span>
          </div>
        )}
        <button
          onClick={toggleCollapse}
          className={cn(
            "flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-sidebar-accent transition-all shrink-0",
            collapsed
              ? "absolute -right-3 top-6 w-6 h-6 bg-card border border-border rounded-full shadow-md"
              : "w-7 h-7"
          )}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? (
            <ChevronRight className="w-3.5 h-3.5" />
          ) : (
            <ChevronLeft className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto py-4 px-3">
        {navSections.map((section) => (
          <div key={section.label} className="mb-4">
            {!collapsed && (
              <p className="eyebrow px-3 mb-2">{section.label}</p>
            )}
            <div className="space-y-1">
              {section.items.map((item) => {
                const Icon = item.icon;
                const isActive = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    prefetch={false}
                    className={cn(
                      "flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13px] font-medium transition-all relative overflow-hidden",
                      isActive
                        ? "bg-[rgba(217,164,65,0.1)] text-foreground shadow-[inset_0_1px_0_rgba(255,252,245,0.06),0_4px_12px_rgba(217,164,65,0.08)]"
                        : "text-sidebar-foreground hover:text-foreground hover:bg-sidebar-accent",
                      collapsed && "justify-center px-2"
                    )}
                    title={collapsed ? item.label : undefined}
                  >
                    {isActive && (
                      <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-[#d9a441] rounded-r-full shadow-[0_0_8px_rgba(217,164,65,0.55)]" />
                    )}
                    <Icon
                      className={cn(
                        "w-[18px] h-[18px] shrink-0 transition-colors",
                        isActive ? "text-[#d9a441]" : "text-muted-foreground"
                      )}
                    />
                    {!collapsed && item.label}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom Section */}
      <div className="shrink-0 border-t border-sidebar-border">
        {/* Alert sound — the click also unlocks the audio context */}
        <div className={cn("px-3 pt-3 pb-0.5", collapsed && "flex justify-center")}>
          <SoundToggle collapsed={collapsed} />
        </div>

        {/* Theme Toggle */}
        <div className={cn("px-3 pt-3 pb-1.5", collapsed && "flex justify-center")}>
          <button
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className={cn(
              "flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-[13px] font-medium text-sidebar-foreground hover:text-foreground hover:bg-sidebar-accent transition-all w-full",
              collapsed && "justify-center px-2 w-auto"
            )}
            title={collapsed ? "Toggle theme" : undefined}
          >
            <Sun className="w-[18px] h-[18px] shrink-0 hidden dark:block" />
            <Moon className="w-[18px] h-[18px] shrink-0 dark:hidden" />
            {!collapsed && mounted && (
              <span>{theme === "dark" ? "Light Mode" : "Dark Mode"}</span>
            )}
            {!collapsed && !mounted && <span>Toggle theme</span>}
          </button>
        </div>

        {/* Scanner heartbeat (live from /api/health) */}
        <div className={cn("px-3 pb-3 pt-1.5", collapsed && "flex justify-center")}>
          <div
            className={cn(
              "flex items-center gap-2.5 px-3 py-2.5 rounded-xl border",
              healthPending
                ? "bg-white/[0.03] border-border"
                : stale || !health
                  ? "bg-red-500/[0.08] border-red-500/[0.2]"
                  : "bg-emerald-500/[0.08] border-emerald-500/[0.15]",
              collapsed && "px-2"
            )}
          >
            <div className="relative w-2 h-2 shrink-0">
              {!stale && health && (
                <div className="absolute inset-0 rounded-full bg-emerald-400 animate-ping opacity-75" />
              )}
              <div
                className={cn(
                  "relative w-2 h-2 rounded-full",
                  healthPending
                    ? "bg-muted-foreground"
                    : stale || !health
                      ? "bg-red-400"
                      : "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                )}
              />
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <span className="text-[13px] font-medium text-foreground block leading-tight">
                  {healthPending
                    ? "Scanner…"
                    : stale || !health
                      ? "Scanner stale"
                      : "Scanner live"}
                </span>
                <span className="text-[11px] text-muted-foreground block leading-tight mt-0.5">
                  {scanAgeMin != null ? `${scanAgeMin}m since scan` : "no data"}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
