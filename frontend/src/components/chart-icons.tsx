"use client";

import type { SVGProps } from "react";

/**
 * Chart iconography modelled on TradingView's toolbar: one 24px grid, thin
 * strokes, round caps and joins, monochrome — colour comes from `currentColor`.
 * Shapes are kept optically balanced so they stay legible at 14–18px.
 */
type IconProps = SVGProps<SVGSVGElement>;

function base(props: IconProps): IconProps {
  return {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    ...props,
  };
}

// ── Toolbar & drawing tools ──────────────────────────────────────────────────

export function IconCursor(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path
        d="M5.5 3.5 L19 11.2 L12.6 12.9 L9.4 19 Z"
        fill="currentColor"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconTrendline(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M6.8 17.2 L17.2 6.8" />
      <circle cx="5" cy="19" r="2.1" fill="currentColor" stroke="none" />
      <circle cx="19" cy="5" r="2.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconRay(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M6.8 17.2 L19 5" />
      <path d="M13 5 H19 V11" />
      <circle cx="5" cy="19" r="2.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconExtLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3.2 20.8 L20.8 3.2" />
      <circle cx="8.5" cy="15.5" r="2" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="8.5" r="2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconHLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2.5 12 H13.5" />
      <rect x="13.5" y="8" width="8" height="8" rx="2" />
      <path d="M16.4 12 H18.6" opacity="0.7" />
    </svg>
  );
}

export function IconHRay(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="4.5" cy="12" r="2.1" fill="currentColor" stroke="none" />
      <path d="M6.8 12 H20.5" />
      <path d="M16.5 8 L20.5 12 L16.5 16" />
    </svg>
  );
}

export function IconVLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 2.5 V21.5" />
      <path d="M8.5 7.5 H15.5" opacity="0.6" />
      <path d="M8.5 16.5 H15.5" opacity="0.6" />
    </svg>
  );
}

export function IconRectangle(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="3.5" y="5" width="17" height="14" rx="1.75" />
    </svg>
  );
}

/** Fib retracement — stacked levels stepping off a left anchor spine. */
export function IconFib(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4.5 5 V19" opacity="0.55" />
      <path d="M4.5 5 H20.5" />
      <path d="M4.5 9.6 H16.5" />
      <path d="M4.5 14.2 H13.5" />
      <path d="M4.5 18.8 H11" />
    </svg>
  );
}

export function IconArrow(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 20 L19.5 4.5" />
      <path d="M11 4.5 H19.5 V13" />
    </svg>
  );
}

export function IconEllipse(props: IconProps) {
  return (
    <svg {...base(props)}>
      <ellipse cx="12" cy="12" rx="8.5" ry="6.25" />
    </svg>
  );
}

export function IconCrossLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 2.5 V21.5" />
      <path d="M2.5 12 H21.5" />
    </svg>
  );
}

export function IconBrush(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3.5 16.5 C5.4 9.5 8 8 10 11.5 C12 15 14 15.5 15.6 11 C16.7 8 18.4 6.7 20.5 8.2" />
    </svg>
  );
}

export function IconText(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M5 5.5 H19" />
      <path d="M12 5.5 V18.5" />
      <path d="M8.5 18.5 H15.5" />
    </svg>
  );
}

export function IconNote(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M7 4.5 H17 A3.5 3.5 0 0 1 20.5 8 V13 A3.5 3.5 0 0 1 17 16.5 H12.5 L8 20.5 V16.5 H7 A3.5 3.5 0 0 1 3.5 13 V8 A3.5 3.5 0 0 1 7 4.5 Z" />
      <path d="M7.5 9 H16.5" opacity="0.75" />
      <path d="M7.5 12 H13" opacity="0.75" />
    </svg>
  );
}

/** Long position — target zone shaded above the entry line. */
export function IconLongPos(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="4.5" y="3.5" width="15" height="8" rx="1.5" fill="currentColor" fillOpacity="0.26" />
      <rect x="4.5" y="12.5" width="15" height="8" rx="1.5" />
      <path d="M2.5 12 H21.5" />
    </svg>
  );
}

/** Short position — target zone shaded below the entry line. */
export function IconShortPos(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="4.5" y="3.5" width="15" height="8" rx="1.5" />
      <rect x="4.5" y="12.5" width="15" height="8" rx="1.5" fill="currentColor" fillOpacity="0.26" />
      <path d="M2.5 12 H21.5" />
    </svg>
  );
}

export function IconAlertBell(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 3.25 C8.6 3.25 6.25 5.8 6.25 9.1 V12.6 C6.25 13.8 5.75 14.8 4.75 15.75 L4 16.5 H20 L19.25 15.75 C18.25 14.8 17.75 13.8 17.75 12.6 V9.1 C17.75 5.8 15.4 3.25 12 3.25 Z" />
      <path d="M9.9 19.2 C10.3 20.2 11.1 20.75 12 20.75 C12.9 20.75 13.7 20.2 14.1 19.2" />
    </svg>
  );
}

/** Measure — TradingView's ruler: diagonal body with tick marks. */
export function IconMeasure(props: IconProps) {
  return (
    <svg {...base(props)}>
      <g transform="rotate(-45 12 12)">
        <rect x="3" y="8.25" width="18" height="7.5" rx="1.5" />
        <path d="M6.5 8.25 V11.25" />
        <path d="M10 8.25 V11.25" />
        <path d="M13.5 8.25 V11.25" />
        <path d="M17 8.25 V11.25" />
      </g>
    </svg>
  );
}

// ── Chart-type glyphs (for the series menu) ──────────────────────────────────

export function IconCandles(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M7 3.5 V6" />
      <rect x="4.25" y="6" width="5.5" height="10.5" rx="1" fill="currentColor" stroke="none" />
      <path d="M7 16.5 V20.5" />
      <path d="M17 2.5 V5.5" />
      <rect x="14.25" y="5.5" width="5.5" height="8.5" rx="1" />
      <path d="M17 14 V18.5" />
    </svg>
  );
}

export function IconHeikin(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M7 3.5 V6.5" />
      <rect x="4.25" y="6.5" width="5.5" height="8.5" rx="1" fill="currentColor" stroke="none" />
      <path d="M7 15 V19.5" />
      <path d="M17 2.5 V6" />
      <rect x="14.25" y="6" width="5.5" height="6.5" rx="1" fill="currentColor" stroke="none" />
      <path d="M17 12.5 V18.5" />
    </svg>
  );
}

export function IconHollow(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M7 3.5 V5.5" />
      <rect x="4.25" y="5.5" width="5.5" height="11.5" rx="1" />
      <path d="M7 17 V20.5" />
      <path d="M17 2.5 V4.5" />
      <rect x="14.25" y="4.5" width="5.5" height="8.5" rx="1" />
      <path d="M17 13 V18.5" />
    </svg>
  );
}

export function IconBars(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M7 3.5 V20.5" />
      <path d="M4.25 6.5 H7" />
      <path d="M7 16.5 H9.75" />
      <path d="M17 2.5 V18.5" />
      <path d="M14.25 5.5 H17" />
      <path d="M17 14.5 H19.75" />
    </svg>
  );
}

export function IconLine(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3 17 L8.5 10.5 L13.5 13.5 L21 5.5" />
    </svg>
  );
}

export function IconArea(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path
        d="M3 17 L8.5 10.5 L13.5 13.5 L21 5.5 V20.5 H3 Z"
        fill="currentColor"
        stroke="none"
        opacity="0.2"
      />
      <path d="M3 17 L8.5 10.5 L13.5 13.5 L21 5.5" />
    </svg>
  );
}

// ── Utility glyphs (rail, toolbar, legend) ───────────────────────────────────

export function IconMagnet(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M5.5 7 V12 A6.5 6.5 0 0 0 18.5 12 V7" />
      <rect x="3.4" y="2.8" width="4.2" height="4.4" rx="0.9" fill="currentColor" stroke="none" />
      <rect x="16.4" y="2.8" width="4.2" height="4.4" rx="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconZoomIn(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.4 15.4 L21 21" />
      <path d="M10.5 7.5 V13.5" />
      <path d="M7.5 10.5 H13.5" />
    </svg>
  );
}

export function IconZoomOut(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.4 15.4 L21 21" />
      <path d="M7.5 10.5 H13.5" />
    </svg>
  );
}

export function IconEye(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2.5 12 C5.2 7.4 8.5 5 12 5 C15.5 5 18.8 7.4 21.5 12 C18.8 16.6 15.5 19 12 19 C8.5 19 5.2 16.6 2.5 12 Z" />
      <circle cx="12" cy="12" r="3.1" />
    </svg>
  );
}

export function IconEyeOff(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2.5 12 C5.2 7.4 8.5 5 12 5 C15.5 5 18.8 7.4 21.5 12 C18.8 16.6 15.5 19 12 19 C8.5 19 5.2 16.6 2.5 12 Z" />
      <path d="M4 4 L20 20" />
    </svg>
  );
}

export function IconTrash(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 7 H20" />
      <path d="M9.5 7 V5.5 A1.5 1.5 0 0 1 11 4 H13 A1.5 1.5 0 0 1 14.5 5.5 V7" />
      <path d="M6 7 L6.8 19.1 A1.9 1.9 0 0 0 8.7 21 H15.3 A1.9 1.9 0 0 0 17.2 19.1 L18 7" />
      <path d="M10.25 11 V16.5" />
      <path d="M13.75 11 V16.5" />
    </svg>
  );
}

export function IconReplay(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3 12 A9 9 0 1 0 12 3 A9.75 9.75 0 0 0 5.26 5.74 L3 8" />
      <path d="M3 3 V8 H8" />
      <path d="M10.2 9.1 L15.4 12 L10.2 14.9 Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconCamera(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3.5 8.75 A2.25 2.25 0 0 1 5.75 6.5 H8.1 L9.6 4 H14.4 L15.9 6.5 H18.25 A2.25 2.25 0 0 1 20.5 8.75 V17.25 A2.25 2.25 0 0 1 18.25 19.5 H5.75 A2.25 2.25 0 0 1 3.5 17.25 Z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  );
}

export function IconFullscreen(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 9 V4 H9" />
      <path d="M15 4 H20 V9" />
      <path d="M20 15 V20 H15" />
      <path d="M9 20 H4 V15" />
    </svg>
  );
}
