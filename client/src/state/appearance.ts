import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { DEFAULT_THEME, normalizeHex, themeById, type ThemeId } from '../ui/themes';

/**
 * How the app looks. Kept apart from the other prefs because the theme is
 * needed synchronously, before the first screen builds its styles: it is
 * read from a small file (localStorage in a browser or the Mac app) when the
 * module loads, and written straight back on every change.
 */
export type TerminalFont = 'geist' | 'system';
export type Appearance = {
  theme: ThemeId;
  /** Overrides the theme's terminal colours; null follows the theme. */
  terminalBackground: string | null;
  terminalText: string | null;
  /** Line height as a multiple of the font size. */
  lineHeight: number;
  font: TerminalFont;
  /**
   * On a light background, programs that assume a dark terminal (Claude
   * Code, ls, git) print pale text and dark bars: lift them to a readable
   * contrast.
   */
  adaptColors: boolean;
  /** Chat-mode text, as a multiple of its normal size. */
  chatScale: number;
};

export const LINE_HEIGHTS = [
  { value: 1.15, label: '紧凑' },
  { value: 1.3, label: '标准' },
  { value: 1.45, label: '舒适' },
  { value: 1.6, label: '宽松' },
] as const;
export const CHAT_SCALES = [
  { value: 0.9, label: '小' },
  { value: 1, label: '标准' },
  { value: 1.15, label: '大' },
  { value: 1.3, label: '特大' },
] as const;

export const DEFAULT_APPEARANCE: Appearance = {
  theme: DEFAULT_THEME,
  terminalBackground: null,
  terminalText: null,
  lineHeight: 1.3,
  font: 'geist',
  adaptColors: true,
  chatScale: 1,
};

const KEY = 'panecast.appearance.v1';
const FILE = 'panecast-appearance.json';

function nearest(value: unknown, options: readonly { value: number }[], fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return options.reduce((best, option) => (Math.abs(option.value - value) < Math.abs(best - value) ? option.value : best), options[0].value);
}

/** From untrusted storage: anything missing or malformed takes its default. */
export function sanitizeAppearance(value: unknown): Appearance {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<keyof Appearance, unknown>>;
  return {
    theme: themeById(v.theme).id,
    terminalBackground: normalizeHex(v.terminalBackground),
    terminalText: normalizeHex(v.terminalText),
    lineHeight: nearest(v.lineHeight, LINE_HEIGHTS, DEFAULT_APPEARANCE.lineHeight),
    font: v.font === 'system' ? 'system' : 'geist',
    adaptColors: typeof v.adaptColors === 'boolean' ? v.adaptColors : DEFAULT_APPEARANCE.adaptColors,
    chatScale: nearest(v.chatScale, CHAT_SCALES, DEFAULT_APPEARANCE.chatScale),
  };
}

type Storage = { read(): string | null; write(text: string): void };

function fileStorage(): Storage {
  // Loaded lazily: the module is also imported by tests and the web build.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { File, Paths } = require('expo-file-system') as typeof import('expo-file-system');
  const file = () => new File(Paths.document, FILE);
  return {
    read: () => { const f = file(); return f.exists ? f.textSync() : null; },
    write: (text) => { const f = file(); if (!f.exists) f.create(); f.writeSync(text); },
  };
}

function browserStorage(): Storage {
  return {
    read: () => window.localStorage.getItem(KEY),
    write: (text) => window.localStorage.setItem(KEY, text),
  };
}

let storage: Storage | null = null;
function store(): Storage | null {
  if (storage) return storage;
  try {
    storage = Platform.OS === 'web' ? (typeof window !== 'undefined' && window.localStorage ? browserStorage() : null) : fileStorage();
  } catch { storage = null; }
  return storage;
}

function load(): Appearance {
  try {
    const text = store()?.read();
    return sanitizeAppearance(text ? JSON.parse(text) : null);
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

let current: Appearance = load();
/** What this run of the app started with: the theme of every style sheet. */
const started: Appearance = current;
const listeners = new Set<() => void>();

export function startupAppearance(): Appearance { return started; }
export function getAppearance(): Appearance { return current; }

export function subscribeAppearance(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Applies and saves a change. Returns false when it could not be saved: it
 * still applies for this run, but a theme (which needs a restart) would be
 * lost.
 */
export function setAppearance(patch: Partial<Appearance>): boolean {
  const next = sanitizeAppearance({ ...current, ...patch });
  if (JSON.stringify(next) === JSON.stringify(current)) return true;
  current = next;
  let saved = false;
  try {
    const storage = store();
    if (storage) { storage.write(JSON.stringify(next)); saved = true; }
  } catch { /* Kept for this run only. */ }
  for (const listener of listeners) listener();
  return saved;
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);
}

/** Test hook: restores the defaults without touching storage. */
export function resetAppearanceForTests(value: Appearance = DEFAULT_APPEARANCE): void {
  current = value;
  for (const listener of listeners) listener();
}
