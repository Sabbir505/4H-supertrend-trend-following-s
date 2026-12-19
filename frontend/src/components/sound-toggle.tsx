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
 *
 * `collapsed` drops the label on the narrow desktop rail only; `iconOnly`
 * drops it everywhere.
 */
export function SoundToggle({
  collapsed = false,
  iconOnly = false,
}: {
  collapsed?: boolean;
  iconOnly?: boolean;
}) {
  const [on, setOn] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [checked, setChecked] = useState(false);

  // localStorage is client-only: read it after hydration.
  useEffect(() => {
    const restore = () => {
      setOn(isSoundOn());
      setChecked(true);
    };
    restore();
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
        "flex h-9 w-full items-center gap-3 rounded-lg px-3 text-sm font-medium text-sidebar-foreground transition-colors ease-soft hover:bg-sidebar-accent hover:text-foreground",
        iconOnly && "w-auto justify-center px-0",
        collapsed && !iconOnly && "lg:justify-center lg:px-0"
      )}
    >
      <Icon
        className={cn("size-[18px] shrink-0", blocked ? "text-loss" : undefined)}
      />
      {!iconOnly && (
        <span className={cn(collapsed && "lg:hidden")}>
          {blocked ? "Sound blocked" : on ? "Sound on" : "Sound off"}
        </span>
      )}
    </button>
  );
}
