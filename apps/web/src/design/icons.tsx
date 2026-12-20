import type { ReactNode, SVGProps } from 'react';
import type { StageName } from './palette';

/** Original inline-SVG icon set: 24x24 grid, 1.6 stroke, currentColor. No external assets. */
const PATHS = {
  // Asset kinds
  service: <><rect x="3.5" y="4" width="17" height="6.5" rx="1.8" /><rect x="3.5" y="13.5" width="17" height="6.5" rx="1.8" /><path d="M7 7.25h.01M7 16.75h.01M11 7.25h6M11 16.75h6" /></>,
  records: <><ellipse cx="12" cy="6" rx="7.5" ry="2.8" /><path d="M4.5 6v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.300 7.500-2.800V6M4.500 12v6c0 1.500 3.400 2.800 7.500 2.800s7.500-1.300 7.500-2.800v-6" /></>,
  backup: <><path d="M12 3.2 19 6v5.500c0 4.200-2.800 7.500-7 9.300-4.200-1.800-7-5.100-7-9.300V6z" /><path d="M12 8v7m-3-3 3 3 3-3" /></>,
  workstation: <><rect x="3" y="4.500" width="18" height="11.500" rx="1.800" /><path d="M8.500 20h7M12 16v4" /></>,
  worker: <><path d="M14.500 5.500a4 4 0 0 0-5 5L4 16a1.800 1.800 0 0 0 2.500 2.500l5.500-5.500a4 4 0 0 0 5-5l-2.500 2.500-2-.5-.5-2z" /></>,
  session: <><circle cx="12" cy="8" r="3.500" /><path d="M5 20c.5-4 3.200-6 7-6s6.500 2 7 6z" /></>,
  device: <><rect x="7" y="3" width="10" height="18" rx="2.200" /><path d="M10.500 18h3" /></>,
  process: <><path d="M5 12a7 7 0 0 1 11.500-5.300L19 9M19 12a7 7 0 0 1-11.500 5.300L5 15" /><path d="M19 4.500V9h-4.500M5 19.500V15h4.500" /></>,
  file: <><path d="M6 3.500h8l4 4V20.500H6z" /><path d="M14 3.500v4h4M9 12.500h6M9 16h6" /></>,
  dataset: <><rect x="3.500" y="4" width="17" height="16" rx="1.800" /><path d="M3.500 9.500h17M3.500 15h17M10 9.500V20" /></>,
  identity: <><path d="M4 20V11a8 8 0 0 1 16 0v9" /><path d="M9 20v-8a3 3 0 0 1 6 0v8" /><path d="M2.500 20h19" /></>,
  // Navigation
  simulation: <><path d="M3.500 16a8.500 8.500 0 0 1 17 0z" /><path d="M2.500 19.500h19M12 7.500V4M8.500 12.500l-1-1.500M15.500 12.500l1-1.500" /></>,
  setup: <><path d="M9.500 3.500h5M10.500 3.500v5.500L5 18.500a1.800 1.800 0 0 0 1.600 2.700h10.800A1.800 1.800 0 0 0 19 18.500L13.500 9V3.500" /><path d="M8 15h8" /></>,
  results: <><path d="M4 20V4M4 20h16" /><rect x="7.500" y="11" width="3" height="6.500" rx=".6" /><rect x="12.500" y="7" width="3" height="10.500" rx=".6" /><rect x="17.500" y="13" width="2" height="4.500" rx=".6" /></>,
  research: <><circle cx="10.500" cy="10.500" r="6" /><path d="M15 15l5.500 5.500M8 12.500v-2M10.500 12.500v-5M13 12.500v-3" /></>,
  saves: <><path d="M5 4h11l3 3v13H5z" /><path d="M8 4v5h7V4M8 20v-6h8v6" /></>,
  providers: <><path d="M9 3v4M15 3v4M6 7h12v4a6 6 0 0 1-12 0zM12 17v4" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12 2.800v2.400M12 18.800v2.400M2.800 12h2.400M18.800 12h2.400M5.500 5.500l1.700 1.700M16.800 16.800l1.700 1.700M5.500 18.500l1.700-1.700M16.800 7.200l1.700-1.700" /></>,
  // Playback
  play: <path d="M8 5.500v13l10.500-6.500z" />,
  pause: <path d="M8 5.500v13M16 5.500v13" />,
  step: <path d="M6 5.500v13l9-6.500zM18.500 5.500v13" />,
  runToEnd: <path d="M5 5.500v13l7-6.500zM12 5.500v13l7-6.500z" />,
  stop: <><path d="M8.300 3.500h7.400l4.800 4.800v7.400l-4.800 4.800H8.300l-4.800-4.800V8.300z" /><rect x="9" y="9" width="6" height="6" rx=".8" /></>,
  live: <><circle cx="12" cy="12" r="2.600" /><path d="M7.200 7.200a6.800 6.800 0 0 0 0 9.600M16.800 7.200a6.800 6.800 0 0 1 0 9.600" /></>,
  replay: <><path d="M4.500 12a7.500 7.500 0 1 0 2.400-5.500L4.500 9" /><path d="M4.500 4.500V9H9M12 8v4.500l3 1.500" /></>,
  prev: <path d="M14.500 6 8.500 12l6 6" />,
  next: <path d="M9.500 6l6 6-6 6" />,
  prevEvent: <path d="M6 6v12M18 6l-8 6 8 6z" />,
  nextEvent: <path d="M18 6v12M6 6l8 6-8 6z" />,
  // Chrome
  chevronLeft: <path d="M14.500 6 8.500 12l6 6" />,
  chevronRight: <path d="M9.500 6l6 6-6 6" />,
  panelRight: <><rect x="3.500" y="4.500" width="17" height="15" rx="2" /><path d="M14.500 4.500v15" /></>,
  sun: <><circle cx="12" cy="12" r="3.800" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M5.600 18.400 7 17M17 7l1.400-1.400" /></>,
  moon: <path d="M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10z" />,
  eye: <><path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z" /><circle cx="12" cy="12" r="2.800" /></>,
  shield: <path d="M12 3.200 19 6v5.500c0 4.200-2.800 7.500-7 9.300-4.200-1.800-7-5.100-7-9.300V6z" />,
  chat: <path d="M4 5.500h16v10H11l-4.500 3.500V15.500H4z" />,
  roles: <><circle cx="8" cy="8" r="2.800" /><circle cx="16.500" cy="9" r="2.200" /><path d="M3 19c.4-3.200 2.300-5 5-5s4.600 1.800 5 5M14 14.500c3 0 5.500 1.300 6 4.500" /></>,
  events: <><path d="M5 6h14M5 12h14M5 18h9" /><circle cx="3" cy="6" r=".4" /><circle cx="3" cy="12" r=".4" /><circle cx="3" cy="18" r=".4" /></>,
  adversary: <><path d="M12 3.500 21 19H3z" /><path d="M12 10v4M12 16.500v.01" /></>,
  check: <path d="M5 12.500 10 17.500 19.500 7" />,
  cross: <path d="M6 6l12 12M18 6 6 18" />,
  hourglass: <path d="M6.500 3.500h11M6.500 20.500h11M7.500 3.500c0 4 4.500 5.500 4.500 8.500S7.500 16.500 7.500 20.500M16.500 3.500c0 4-4.500 5.500-4.500 8.500s4.500 4.500 4.500 8.500" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;
export const ASSET_KIND_ICONS = ['service', 'records', 'backup', 'workstation', 'worker', 'session', 'device', 'process', 'file', 'dataset', 'identity'] as const;
export type AssetKindIcon = (typeof ASSET_KIND_ICONS)[number];

/** The curated identity checkpoint is an `id-*` asset whose kind is still `service`. */
export function assetIconFor(kind: string, id?: string): IconName {
  if (id?.startsWith('id-')) return 'identity';
  return (ASSET_KIND_ICONS as readonly string[]).includes(kind) ? (kind as IconName) : 'service';
}

type IconProps = Omit<SVGProps<SVGSVGElement>, 'name'> & { name: IconName; size?: number; title?: string };

export function Icon({ name, size = 16, title, ...rest }: IconProps) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
    role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} focusable="false" className={`icon icon-${name}`} {...rest}>
    {title && <title>{title}</title>}{PATHS[name]}
  </svg>;
}

/** Stage glyph: shape plus colour, so a stage never relies on colour alone. */
export function StageGlyph({ stage, size = 12, title }: { stage: StageName; size?: number; title?: string }) {
  const shape = {
    healthy: <circle cx="12" cy="12" r="7" />,
    defense: <path d="M12 3.500 19 6.500v5c0 4-2.800 7-7 9-4.200-2-7-5-7-9v-5z" />,
    investigate: <path d="M12 3 21 12l-9 9-9-9z" />,
    threat: <path d="M12 3.500 21.500 20h-19z" />,
    adapt: <path d="M12 2.800 19.800 7.400v9.200L12 21.200 4.200 16.600V7.400z" />,
  }[stage];
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} focusable="false" className={`stage-glyph stage-${stage}`}>
    {title && <title>{title}</title>}{shape}
  </svg>;
}
