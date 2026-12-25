/* Small inline SVG icon set (stroke icons, 24x24 grid) so the app has no icon-font dependency. */
import type { ReactElement } from 'react'

const P: Record<string, ReactElement> = {
  files: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.5-4.5" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" /><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" /></>,
  warning: <><path d="M12 3 2 20h20z" /><path d="M12 9v5M12 17h.01" /></>,
  error: <><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6M15 9l-6 6" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5h.01" /></>,
  robot: <><rect x="4" y="8" width="16" height="12" rx="3" /><path d="M12 8V4M9 13h.01M15 13h.01M9 17h6" /><circle cx="12" cy="3.5" r="1" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" /></>,
  doc: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></>,
  board: <><rect x="3" y="4" width="7" height="6" rx="1" /><rect x="14" y="14" width="7" height="6" rx="1" /><path d="M10 7h4a2 2 0 0 1 2 2v5" /></>,
  erd: <><rect x="3" y="3" width="8" height="9" rx="1" /><path d="M3 6.5h8" /><rect x="13" y="12" width="8" height="9" rx="1" /><path d="M13 15.5h8M11 8h3v4" /></>,
  folder: <><path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" /></>,
  folderOpen: <><path d="M3 6a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v2" /><path d="M3 19l3-8h16l-3 8z" /></>,
  file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>,
  json: <><path d="M8 4c-2 0-2 2-2 4s-1 4-2 4c1 0 2 2 2 4s0 4 2 4M16 4c2 0 2 2 2 4s1 4 2 4c-1 0-2 2-2 4s0 4-2 4" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 17-5-5-9 8" /></>,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  plus: <path d="M12 5v14M5 12h14" />,
  newFile: <><path d="M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9z" /><path d="M12 11v6M9 14h6" /></>,
  newFolder: <><path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" /><path d="M12 10v6M9 13h6" /></>,
  refresh: <><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></>,
  collapse: <><path d="M4 4h16v16H4z" /><path d="M8 12h8" /></>,
  split: <><rect x="3" y="4" width="18" height="16" rx="1" /><path d="M12 4v16" /></>,
  eye: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  code: <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />,
  pen: <><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13 7 4 4" /></>,
  history: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 3" /></>,
  bold: <path d="M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z" />,
  italic: <path d="M14 4h-4M14 20h-4M14 4l-4 16" />,
  strike: <><path d="M4 12h16" /><path d="M16 7a4 3 0 0 0-8 0c0 4 8 3 8 8a4 3 0 0 1-8 0" /></>,
  inlineCode: <path d="m9 8-4 4 4 4M15 8l4 4-4 4" />,
  h: <path d="M5 5v14M15 5v14M5 12h10M19 10v9" />,
  list: <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />,
  olist: <path d="M10 6h10M10 12h10M10 18h10M4 5h1v4M4 9h2M4 15h2l-2 3h2" />,
  task: <><rect x="3" y="5" width="6" height="6" rx="1" /><path d="m4.5 8 1 1 2-2M12 8h9M3 16h6M12 16h9" /></>,
  quote: <path d="M5 8h5v5c0 3-2 5-5 5M14 8h5v5c0 3-2 5-5 5" />,
  table: <><rect x="3" y="4" width="18" height="16" rx="1" /><path d="M3 10h18M3 15h18M9 4v16M15 4v16" /></>,
  hr: <path d="M3 12h18" />,
  undo: <><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></>,
  redo: <><path d="m15 14 5-5-5-5" /><path d="M20 9H10a6 6 0 0 0 0 12h3" /></>,
  codeBlock: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m9 10-2 2 2 2M15 10l2 2-2 2" /></>,
  download: <><path d="M12 4v12M7 11l5 5 5-5M4 20h16" /></>,
  fit: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  layout: <><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="8.5" y="14" width="7" height="7" /></>,
  check: <path d="m5 12 5 5 9-10" />,
  dot: <circle cx="12" cy="12" r="4" fill="currentColor" />,
  palette: <><path d="M4 6h16M4 12h10M4 18h6" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4 12H2M22 12h-2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5" /></>,
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
  plug: <><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></>,
  sync: <><path d="M4 12a8 8 0 0 1 14-5.3L20 9" /><path d="M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15" /><path d="M4 20v-5h5" /></>,
  // node kind glyphs
  box: <rect x="4" y="6" width="16" height="12" rx="2" />,
  note: <><path d="M5 4h14v11l-5 5H5z" /><path d="M14 20v-5h5" /></>,
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  actor: <><circle cx="12" cy="6" r="3" /><path d="M12 9v6M6 12h12M8 21l4-6 4 6" /></>,
  client: <><rect x="3" y="4" width="18" height="12" rx="1" /><path d="M8 20h8M12 16v4" /></>,
  service: <><rect x="4" y="4" width="16" height="7" rx="1" /><rect x="4" y="13" width="16" height="7" rx="1" /><path d="M7 7.5h.01M7 16.5h.01" /></>,
  database: <><ellipse cx="12" cy="5.5" rx="7" ry="2.5" /><path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" /></>,
  queue: <><rect x="3" y="8" width="18" height="8" rx="4" /><path d="M8 8v8M12 8v8M16 8v8" /></>,
  storage: <><path d="M4 7h16l-1 13H5z" /><path d="M3 4h18v3H3z" /></>,
  external: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>,
  decision: <path d="M12 3 21 12 12 21 3 12z" />,
  boundary: <rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 3" />,
  group: <><rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 3" /><rect x="7" y="9" width="10" height="8" rx="1" /></>,
  entity: <><rect x="4" y="4" width="16" height="16" rx="1" /><path d="M4 9h16M8 13h8M8 16h5" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8M16 7l2 2" /></>,
  graph: <><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="8" r="2.5" /><circle cx="9" cy="18" r="2.5" /><path d="M8.4 6.5l7.2 1M7 8.3l1.4 7.3M16.4 10l-5.6 6.2" /></>,
  trace: <><path d="m3 6 1.5 1.5L7 5M3 13l1.5 1.5L7 12M11 6.5h10M11 13.5h10M11 20h10" /><circle cx="5" cy="20" r="1.2" /></>,
  review: <><path d="M13 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v3" /><path d="M14 3v5h5M9 12h4M9 16h2" /><path d="m14 18 2.5 2.5L21 15" /></>,
  timeline: <><path d="M6 3v18" /><circle cx="6" cy="7" r="2.2" /><circle cx="6" cy="16" r="2.2" /><path d="M12 5.5h9M12 9h5M12 14.5h9M12 18h5" /></>,
  library: <><path d="M4 4h4v16H4zM8 4h4v16H8z" /><path d="m13.5 5.5 3.8-1 4 14.8-3.8 1zM4 8h4M8 16h4" /></>,
  logo: <><rect x="3" y="3" width="8" height="8" rx="2" /><rect x="13" y="13" width="8" height="8" rx="2" /><path d="M11 7h4a2 2 0 0 1 2 2v4" /></>,
}

export type IconName = keyof typeof P

export function Icon({ name, size, className, title }: { name: IconName | string; size?: number; className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={className} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}>
      {title && <title>{title}</title>}
      {P[name] ?? P.file}
    </svg>
  )
}

/** Icon and accent colour for a file in the explorer and tabs. */
export function fileIcon(path: string, type?: string): { name: IconName; color: string } {
  if (type === 'board' || path.endsWith('.board.json')) return { name: 'board', color: 'var(--c-board)' }
  if (type === 'erd' || path.endsWith('.erd.json')) return { name: 'erd', color: 'var(--c-erd)' }
  if (type === 'timeline') return { name: 'timeline', color: 'var(--c-json)' }
  if (type === 'doc' || /\.(md|markdown)$/i.test(path)) return { name: 'doc', color: 'var(--c-doc)' }
  if (/\.json$/i.test(path)) return { name: 'json', color: 'var(--c-json)' }
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(path)) return { name: 'image', color: 'var(--c-image)' }
  return { name: 'file', color: 'var(--c-file)' }
}
