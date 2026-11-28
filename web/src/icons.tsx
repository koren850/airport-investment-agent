import type { ReactNode } from "react";

// Inline SVG icons (the CSP allows no icon font or CDN). All are decorative: the button or text next to them carries the name.
const Svg = ({ children, className = "icon" }: { children: ReactNode; className?: string }) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    {children}
  </svg>
);

export const PlaneIcon = () => (
  <Svg>
    <path d="M10.5 13.5 3 11l1.2-1.6 7 .6L16 5.2c1-1 2.6-1.4 3.6-.9.5 1 .1 2.6-.9 3.6L14 12.8l.6 7L13 21l-2.5-7.5Z" />
  </Svg>
);
export const SendIcon = () => (
  <Svg>
    <path d="M12 19V5" />
    <path d="m5 12 7-7 7 7" />
  </Svg>
);
export const MicIcon = () => (
  <Svg>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0" />
    <path d="M12 18v3" />
  </Svg>
);
export const CopyIcon = () => (
  <Svg>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h9" />
  </Svg>
);
export const CheckIcon = () => (
  <Svg>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Svg>
);
export const SpeakerIcon = () => (
  <Svg>
    <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4Z" />
    <path d="M16 9a4.5 4.5 0 0 1 0 6" />
    <path d="M18.5 6.5a8 8 0 0 1 0 11" />
  </Svg>
);
export const StopIcon = () => (
  <Svg>
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </Svg>
);
export const ShieldIcon = () => (
  <Svg>
    <path d="M12 3 5 6v5.5c0 4.3 2.9 7.7 7 9.5 4.1-1.8 7-5.2 7-9.5V6l-7-3Z" />
    <path d="m9 12 2.2 2.2L15 10.5" />
  </Svg>
);
export const DatabaseIcon = () => (
  <Svg>
    <ellipse cx="12" cy="6" rx="7" ry="3" />
    <path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6" />
    <path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
  </Svg>
);
export const AlertIcon = () => (
  <Svg>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5v5.5" />
    <path d="M12 16.5h.01" />
  </Svg>
);

export const CloseIcon = () => (
  <Svg>
    <path d="m6 6 12 12" />
    <path d="M18 6 6 18" />
  </Svg>
);
export const PlusIcon = () => (
  <Svg>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </Svg>
);
export const MinusIcon = () => (
  <Svg>
    <path d="M5 12h14" />
  </Svg>
);
export const GlobeIcon = () => (
  <Svg>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18" />
    <path d="M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3Z" />
  </Svg>
);
export const PinIcon = () => (
  <Svg>
    <path d="M12 21s-6.5-5.6-6.5-10.500a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21Z" />
    <circle cx="12" cy="10.5" r="2.3" />
  </Svg>
);
export const SlidersIcon = () => (
  <Svg>
    <path d="M4 7h9" />
    <path d="M17 7h3" />
    <circle cx="15" cy="7" r="2" />
    <path d="M4 17h3" />
    <path d="M11 17h9" />
    <circle cx="9" cy="17" r="2" />
  </Svg>
);
export const ChevronIcon = () => (
  <Svg className="icon chevron">
    <path d="m9 6 6 6-6 6" />
  </Svg>
);
export const ClockIcon = () => (
  <Svg>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.500V12l3 2" />
  </Svg>
);
export const WifiOffIcon = () => (
  <Svg>
    <path d="M3 3l18 18" />
    <path d="M8.5 16.400a5 5 0 0 1 7 0" />
    <path d="M5 12.800a10 10 0 0 1 4.2-2.5" />
    <path d="M19 12.800a10 10 0 0 0-5-2.7" />
    <path d="M2 9a15 15 0 0 1 4.3-2.8" />
    <path d="M22 9a15 15 0 0 0-11-3.9" />
    <path d="M12 20h.01" />
  </Svg>
);
export const LockIcon = () => (
  <Svg>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Svg>
);
export const GaugeIcon = () => (
  <Svg>
    <path d="M4.5 17a8.5 8.5 0 1 1 15 0" />
    <path d="m12 13 3.5-4" />
    <path d="M12 13h.01" />
  </Svg>
);
