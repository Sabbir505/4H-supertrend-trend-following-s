"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

const STORAGE_KEY = "te_sidebar_collapsed";

interface SidebarState {
  /** Desktop rail is narrowed to icons. */
  collapsed: boolean;
  toggle: () => void;
  /** Narrow screens: the sidebar is a drawer, open or closed. */
  mobileOpen: boolean;
  openMobile: () => void;
  closeMobile: () => void;
  /** Full-bleed pages (the Monitor) keep the sidebar in a drawer at every width. */
  forceDrawer: boolean;
  setForceDrawer: (on: boolean) => void;
}

const SidebarStateContext = createContext<SidebarState>({
  collapsed: false,
  toggle: () => {},
  mobileOpen: false,
  openMobile: () => {},
  closeMobile: () => {},
  forceDrawer: false,
  setForceDrawer: () => {},
});

/**
 * Holds the sidebar state above the routed pages so it survives navigation
 * (each page remounts DashboardLayout/Sidebar). The collapse choice is
 * persisted to localStorage; hydration-safe — the first (server + first
 * client) render is expanded, then the stored value is restored.
 */
export function SidebarStateProvider({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [forceDrawer, setForceDrawerState] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(STORAGE_KEY) === "1") {
        // Hydration guard: localStorage only exists on the client, so the
        // stored choice can only be restored after mount.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setCollapsed(true);
      }
    } catch {
      // storage unavailable — stay expanded
    }
  }, []);

  const toggle = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const openMobile = useCallback(() => setMobileOpen(true), []);
  const closeMobile = useCallback(() => setMobileOpen(false), []);
  const setForceDrawer = useCallback((on: boolean) => setForceDrawerState(on), []);

  return (
    <SidebarStateContext.Provider
      value={{ collapsed, toggle, mobileOpen, openMobile, closeMobile, forceDrawer, setForceDrawer }}
    >
      {children}
    </SidebarStateContext.Provider>
  );
}

export function useSidebarState() {
  return useContext(SidebarStateContext);
}
