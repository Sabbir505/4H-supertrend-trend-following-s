"use client";

/**
 * Alert chime. Synthesised rather than shipped as an audio file: no asset to
 * load, no CORS, and the pitch can follow the alert's urgency later.
 *
 * Browsers gate Web Audio behind a user gesture, but the failure is quiet: a
 * context created before any interaction can report state "running" while its
 * clock is frozen at currentTime 0, and every note scheduled against that
 * clock is silent. `state === "running"` is therefore not proof the graph is
 * live — `isClockLive()` checks currentTime instead.
 *
 * Two separate concerns, deliberately:
 *  - playback resumes the context and schedules immediately (a probe that runs
 *    a hair too early must never turn a working context into silence);
 *  - `unlockAudio()` reports whether the clock really moved, so the UI can say
 *    "blocked" instead of leaving the reader guessing.
 */

let context: AudioContext | null = null;
let muted = false;
let mutedLoaded = false;

const MUTE_KEY = "tradeedge.sound.v1";

type AudioContextCtor = typeof AudioContext;

function getContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (context) return context;

  const Ctor: AudioContextCtor | undefined =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextCtor })
      .webkitAudioContext;
  if (!Ctor) return null;

  try {
    context = new Ctor();
  } catch {
    context = null;
  }
  return context;
}

function readMuted(): boolean {
  if (mutedLoaded) return muted;
  mutedLoaded = true;
  try {
    muted = window.localStorage.getItem(MUTE_KEY) === "off";
  } catch {
    // Storage disabled — sound stays on for this session.
  }
  return muted;
}

export function isSoundOn(): boolean {
  return !readMuted();
}

export function setSoundOn(on: boolean): void {
  muted = !on;
  mutedLoaded = true;
  try {
    window.localStorage.setItem(MUTE_KEY, on ? "on" : "off");
  } catch {
    // Storage disabled — the session still honours the toggle.
  }
}

/** A context that is running *and* advancing; the second half is the point. */
function isClockLive(ctx: AudioContext): boolean {
  return ctx.state === "running" && ctx.currentTime > 0;
}

/**
 * Resume from inside a user gesture and confirm the clock actually moved.
 * Returns false when the browser refused — the cue to show "sound blocked".
 */
export async function unlockAudio(): Promise<boolean> {
  const ctx = getContext();
  if (!ctx) return false;

  try {
    if (ctx.state !== "running") await ctx.resume();
  } catch {
    return false;
  }
  if (isClockLive(ctx)) return true;

  // Spinning the pipeline up after resume is not instant — measured at a few
  // hundred ms in Chrome, so allow up to ~1.2s before declaring it blocked.
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (isClockLive(ctx)) return true;
  }
  return false;
}

/** Kept for callers that only need the gesture hook. */
export function primeAudio(): void {
  void unlockAudio();
}

/**
 * A context that has been resumed, or null when the browser refused.
 *
 * Playback does not wait for the clock probe here: notes scheduled relative to
 * currentTime fire as soon as the timeline starts.
 */
async function readyContext(): Promise<AudioContext | null> {
  const ctx = getContext();
  if (!ctx) return null;
  if (ctx.state === "running") return ctx;

  try {
    await ctx.resume();
  } catch {
    return null;
  }
  return ctx;
}

function chime(ctx: AudioContext, at: number, freq: number, duration: number, gain: number) {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, at);
  // A hair of downward glide sounds like a bell rather than a test tone.
  osc.frequency.exponentialRampToValueAtTime(freq * 0.985, at + duration);

  env.gain.setValueAtTime(0.0001, at);
  env.gain.exponentialRampToValueAtTime(gain, at + 0.012);
  env.gain.exponentialRampToValueAtTime(0.0001, at + duration);

  osc.connect(env).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + duration + 0.02);
}

/**
 * Two-note rising chime, the shape most charting platforms use for a price
 * alert: bright enough to notice from another window, short enough to not be
 * obnoxious if several alerts fire together.
 */
export async function playAlertSound(): Promise<void> {
  if (!isSoundOn()) return;
  const ctx = await readyContext();
  if (!ctx) return;

  const now = ctx.currentTime + 0.01;
  chime(ctx, now, 880, 0.18, 0.16);
  chime(ctx, now + 0.14, 1320, 0.28, 0.13);
}

export async function playClickSound(): Promise<void> {
  if (!isSoundOn()) return;
  const ctx = await readyContext();
  if (!ctx) return;
  chime(ctx, ctx.currentTime + 0.005, 1760, 0.05, 0.04);
}
