"use client";

import { useEffect, useState } from "react";
import { Volume2, VolumeOff, VolumeX } from "lucide-react";
import { cn } from "@/lib/utils";
import { isSoundOn, playAlertSound, setSoundOn, unlockAudio } from "@/lib/sound";

/**
 * Alert-sound control.
 *
 * Browsers only start Web Audio after a gesture, and a context created before
 * one can look "running" while its clock is frozen — audible silence with no
 * error. Clicking here is a gesture, so it doubles as the unlock: enabling
 * sound resumes the context, confirms the clock moved, and plays the chime as
 * proof. When the browser still refuses, the button says so instead of leaving
 * the reader guessing.
 */
export function SoundToggle({ collapsed = false }: { collapsed?: boolean }) {
  const [on, setOn] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [checked, setChecked] = useState(false);

  // localStorage is client-only: read it after hydration.
  useEffect(() => {
    setOn(isSoundOn());
    setChecked(true);
  }, []);

  const attemptUnlock = async () => {
    const ok = await unlockAudio();
    setBlocked(!ok);
    if (ok) await playAlertSound();
  };

  const toggle = async () => {
    if (blocked) {
      await attemptUnlock();
      return;
    }
    if (on) {
      setSoundOn(false);
      setOn(false);
      return;
    }
    setSoundOn(true);
    setOn(true);
    await attemptUnlock();
  };

  const label = !checked
    ? "Alert sound"
    : blocked
      ? "Sound blocked by the browser — click to retry"
      : on
        ? "Sound on — click to mute"
        : "Sound muted — click to enable";

  const Icon = blocked ? VolumeOff : on ? Volume2 : VolumeX;

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      aria-pressed={on && !blocked}
      title={label}
      className={cn(
        "flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-[13px] font-medium text-sidebar-foreground hover:text-foreground hover:bg-sidebar-accent transition-all w-full",
        collapsed && "justify-center px-2 w-auto"
      )}
    >
      <Icon
        className={cn(
          "w-[18px] h-[18px] shrink-0",
          blocked ? "text-red-400" : "text-muted-foreground"
        )}
      />
      {!collapsed && (
        <span>
          {blocked ? "Sound blocked" : on ? "Sound on" : "Sound off"}
        </span>
      )}
    </button>
  );
}
