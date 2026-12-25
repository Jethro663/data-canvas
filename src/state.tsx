/**
 * App-wide state shared by the shell and editors: workspace tree, open tabs
 * (in up to two editor groups, side by side), dirty flags,
 * toasts and modal prompts.
 *
 * Tabs are keyed by workspace-relative path (history views use
 * "history:<path>"). Editors report unsaved changes with `setDirty` and
 * register a save function with `registerSaver` so that Ctrl+S, "Save all"
 * and the close-tab guard work the same way for every editor type.
 */
import { createContext, useContext } from 'react'
import type { Entry, Status, Tree } from './api'
import type { CodeScan } from './scan/useScan'

export interface Tab { key: string; path: string; view: 'item' | 'history' | 'graph' | 'trace' | 'review' | 'timeline' | 'library' | 'scan' | 'welcome' | 'agents-guide'; deleted?: boolean }
export interface Group { tabs: Tab[]; active: string | null }
export type Toast = { id: number; text: string; kind: 'info' | 'error' | 'agent'; action?: { label: string; run: () => void } }

export interface AskOptions { title: string; message?: string; placeholder?: string; value?: string; ok?: string; alt?: string; danger?: boolean; input?: boolean; choices?: { label: string; value: string }[] }

export interface AppCtx {
  status: Status
  tree: Tree
  entries: Map<string, Entry>
  byId: Map<string, Entry>
  groups: Group[]
  focused: number
  dirty: Set<string>
  theme: 'dark' | 'light'
  openPath: (path: string, opts?: { view?: Tab['view']; group?: number; anchor?: string }) => void
  closeTab: (key: string, group?: number) => Promise<void>
  setDirty: (key: string, dirty: boolean) => void
  registerSaver: (key: string, fn: (() => Promise<void>) | null) => void
  toast: (text: string, kind?: Toast['kind'], action?: Toast['action']) => void
  ask: (opts: AskOptions) => Promise<string | null>
  refresh: () => Promise<void>
  runCommand: (id: string) => void
  /** The last comparison of the code with the canvas (scan/useScan.ts). */
  scan: CodeScan
  /** Open the dialog that makes a pack of this item. */
  makePack: (path: string) => void
  newItem: (type: 'doc' | 'board' | 'erd', dir?: string, opts?: { kind?: string; title?: string; content?: string }) => Promise<void>
}

export const Ctx = createContext<AppCtx>(null as unknown as AppCtx)
export const useApp = () => useContext(Ctx)

/** The anchor (heading id) an editor should scroll to after opening, set by openPath. */
export const pendingAnchor = new Map<string, string>()
