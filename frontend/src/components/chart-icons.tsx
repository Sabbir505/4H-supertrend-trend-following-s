"use client";

import type { SVGProps } from "react";

/**
 * Chart iconography modelled on TradingView's toolbar: 16px box, thin
 * strokes, round caps, monochrome — colour comes from `currentColor`.
 */
type IconProps = SVGProps<SVGSVGElement>;

function base(props: IconProps): IconProps {
  return {
    width: 16,
    height: 16,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.3,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    ...props,
  };
}

export function IconTrendline(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2.5 13.5 L13.5 2.5" />
      <rect x="1.2" y="12.2" width="2.6" height="2.6" fill="currentColor" stroke="none" opacity="0.9" />
      <rect x="12.2" y="1.2" width="2.6" height="2.6" fill="currentColor" stroke="none" opacity="0.9" />
    </svg>
  );
}

export function IconRay(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2.5 13.5 L13.5 2.5" />
      <path d="M9.5 2.5 H13.5 V6.5" />
    </svg>
  );
}

export function IconHLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M5.5 8 H14.5" />
      <circle cx="3" cy="8" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconHRay(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4.5 8 H14.5" />
      <circle cx="2.6" cy="8" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconVLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M8 2.5 V13.5" />
      <circle cx="8" cy="13.4" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconExtLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M1.8 12.5 L14.2 3.5" />
      <path d="M1.8 12.5 V10" opacity="0.7" />
      <path d="M14.2 3.5 V6" opacity="0.7" />
    </svg>
  );
}

export function IconRectangle(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="2.5" y="4" width="11" height="8" rx="0.5" />
    </svg>
  );
}

/** Fib retracement — TV uses a stack of shortening horizontal lines. */
export function IconFib(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2 4 H14" />
      <path d="M2 7 H11" />
      <path d="M2 10 H8.5" />
      <path d="M2 13 H6" />
    </svg>
  );
}

export function IconBrush(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M10.5 2.5 L13.5 5.5 L5.5 13.5 L2 14 L2.5 10.5 Z" />
      <path d="M9 4 L12 7" opacity="0.6" />
    </svg>
  );
}

export function IconText(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3 3.5 H13" />
      <path d="M8 3.5 V13" />
      <path d="M6 13 H10" />
    </svg>
  );
}

export function IconAlertBell(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M8 2 C5.8 2 4.2 3.7 4.2 6 V9 L3 11 H13 L11.8 9 V6 C11.8 3.7 10.2 2 8 2 Z" />
      <path d="M6.7 13 C6.9 13.8 7.4 14.2 8 14.2 C8.6 14.2 9.1 13.8 9.3 13" />
    </svg>
  );
}

export function IconMagnet(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 2.5 V8 a4 4 0 0 0 8 0 V2.5" />
      <path d="M4 2.5 H7 V5 H4 Z" fill="currentColor" stroke="none" opacity="0.85" />
      <path d="M9 2.5 H12 V5 H9 Z" fill="currentColor" stroke="none" opacity="0.85" />
    </svg>
  );
}

/** Measure — TV's ruler: diagonal with tick marks. */
export function IconMeasure(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="1.8" y="6.2" width="12.4" height="3.6" rx="0.6" transform="rotate(-33 8 8)" />
      <path d="M5.4 8.9 L6 9.9" opacity="0.7" />
      <path d="M8 7.2 L8.6 8.2" opacity="0.7" />
      <path d="M10.6 5.4 L11.2 6.4" opacity="0.7" />
    </svg>
  );
}

// ── Chart-type glyphs (for the series menu) ──────────────────────────────────

export function IconCandles(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M5 2 V14" opacity="0.7" />
      <rect x="3.5" y="5" width="3" height="5.5" fill="currentColor" stroke="none" opacity="0.85" />
      <path d="M11 1.5 V13.5" opacity="0.7" />
      <rect x="9.5" y="4" width="3" height="5" fill="none" />
    </svg>
  );
}

export function IconHeikin(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M5 2 V14" opacity="0.7" />
      <rect x="3.5" y="4.5" width="3" height="6.5" fill="currentColor" stroke="none" opacity="0.85" />
      <path d="M11 1.5 V13.5" opacity="0.7" />
      <rect x="9.5" y="5.5" width="3" height="6" fill="none" />
    </svg>
  );
}

export function IconHollow(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M5 2 V14" opacity="0.7" />
      <rect x="3.5" y="5" width="3" height="5.5" />
      <path d="M11 1.5 V13.5" opacity="0.7" />
      <rect x="9.5" y="4" width="3" height="5" fill="currentColor" stroke="none" opacity="0.85" />
    </svg>
  );
}

export function IconBars(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M5.5 2.5 V13.5" />
      <path d="M3.5 5 H5.5" />
      <path d="M5.5 10 H7.5" />
      <path d="M10.5 1.5 V12.5" />
      <path d="M8.5 4 H10.5" />
      <path d="M10.5 9 H12.5" />
    </svg>
  );
}

export function IconLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2 11.5 L6 6.5 L9 9 L14 3.5" />
    </svg>
  );
}

export function IconArea(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2 11.5 L6 6.5 L9 9 L14 3.5" />
      <path d="M2 11.5 L6 6.5 L9 9 L14 3.5 V14 H2 Z" fill="currentColor" stroke="none" opacity="0.22" />
    </svg>
  );
}

export function IconArrow(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2.5 13.5 L12.5 3.5" />
      <path d="M7.5 3.5 H12.5 V8.5" />
    </svg>
  );
}

export function IconEllipse(props: IconProps) {
  return (
    <svg {...base(props)}>
      <ellipse cx="8" cy="8" rx="5.8" ry="4" />
    </svg>
  );
}

export function IconCrossLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M8 1.5 V14.5" />
      <path d="M1.5 8 H14.5" />
    </svg>
  );
}

export function IconNote(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="2" y="4" width="12" height="8" rx="1.5" />
      <path d="M5 8 H11" opacity="0.7" />
    </svg>
  );
}

/** Long position — TV's risk/reward tool: target above entry, stop below. */
export function IconLongPos(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="3" y="2.5" width="10" height="4.5" fill="currentColor" stroke="none" opacity="0.4" />
      <rect x="3" y="9" width="10" height="4.5" fill="none" />
      <path d="M3 7 H13" strokeWidth="1.6" />
    </svg>
  );
}

export function IconShortPos(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="3" y="2.5" width="10" height="4.5" fill="none" />
      <rect x="3" y="9" width="10" height="4.5" fill="currentColor" stroke="none" opacity="0.4" />
      <path d="M3 7 H13" strokeWidth="1.6" />
    </svg>
  );
}

// ── Utility glyphs (TV's camera / zoom / fullscreen) ─────────────────────────

export function IconCamera(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2.5 5.5 H5 L6.2 3.5 H9.8 L11 5.5 H13.5 V12.5 H2.5 Z" />
      <circle cx="8" cy="8.8" r="2.2" />
    </svg>
  );
}

export function IconZoomIn(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5 L14 14" />
      <path d="M7 5 V9 M5 7 H9" />
    </svg>
  );
}

export function IconZoomOut(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5 L14 14" />
      <path d="M5 7 H9" />
    </svg>
  );
}

export function IconFullscreen(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2.5 5.5 V2.5 H5.5" />
      <path d="M10.5 2.5 H13.5 V5.5" />
      <path d="M13.5 10.5 V13.5 H10.5" />
      <path d="M5.5 13.5 H2.5 V10.5" />
    </svg>
  );
}
