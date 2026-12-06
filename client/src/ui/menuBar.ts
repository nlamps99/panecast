import { useEffect, useSyncExternalStore } from 'react';

import { attentionCounts, attentionTitle, type AttentionKind } from '../session/attention';
import { desktopBridge, desktopOnWindows, type TrayModel } from '../platform/desktop';
import { attentionStore, type AttentionRow } from '../state/attention';
import { openPointer } from '../state/navigation';
import { showNotice } from './quickOpenState';

/**
 * The Mac menu bar's status item: the icon, counts beside it (「▶2 ●1 ?1」:
 * running, new results, questions; nothing when all are zero) and a menu
 * listing those terminals on every paired computer. Choosing one brings the
 * window back on it. 设置 › 通知 can turn it off.
 */
const SECTIONS: { kind: AttentionKind; label: string }[] = [
  { kind: 'question', label: '等你回答' }, { kind: 'result', label: '有新结果' }, { kind: 'running', label: '正在运行' },
];
const PER_SECTION = 8;
const TEXT_LIMIT = 48;

const clip = (text: string) => (text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 1)}…` : text);

/** The model sent to the Mac app, and which row each menu item opens. */
export function trayModel(rows: readonly AttentionRow[]): { model: TrayModel; targets: Map<string, AttentionRow> } {
  const targets = new Map<string, AttentionRow>();
  const computers = new Set(rows.map((row) => row.computerId)).size;
  const sections = SECTIONS.map(({ kind, label }) => {
    const all = rows.filter((row) => row.kind === kind);
    const items = all.slice(0, PER_SECTION).map((row) => {
      const id = `t${targets.size}`;
      targets.set(id, row);
      const name = row.surfaceId ? `${row.workspaceTitle} · ${row.title}` : row.workspaceTitle;
      return { id, text: clip(`${computers > 1 ? `${row.computerName}：` : ''}${name}`) };
    });
    return { label: `${label}（${all.length}）`, items, more: all.length > PER_SECTION ? `还有 ${all.length - PER_SECTION} 个…` : null };
  });
  return { model: { title: attentionTitle(attentionCounts(rows)), sections, empty: '没有正在运行或等你处理的终端' }, targets };
}

const KEY = 'panecast.menuBarStatus';
let enabled = readEnabled();
const listeners = new Set<() => void>();
function readEnabled(): boolean {
  try { return typeof localStorage === 'undefined' || localStorage.getItem(KEY) !== 'off'; } catch { return true; }
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const get = () => enabled;
/** Whether the status item shows (设置 › 通知 › 菜单栏状态). */
export function useMenuBarEnabled(): boolean { return useSyncExternalStore(subscribe, get, get); }
export function setMenuBarEnabled(value: boolean): void {
  enabled = value;
  try { localStorage.setItem(KEY, value ? 'on' : 'off'); } catch { /* lasts until restart */ }
  for (const listener of listeners) listener();
}
/** Only the Mac app has a menu bar to put it in. */
export function menuBarAvailable(): boolean { return Boolean(desktopBridge()?.setTray) && !desktopOnWindows(); }

/** Keeps the status item in step with `attentionStore`; mounted once in the root layout. */
export function useMenuBarStatus(): void {
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge?.setTray || desktopOnWindows()) return;
    const store = attentionStore();
    let targets = new Map<string, AttentionRow>();
    let sent = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const push = () => {
      if (!enabled) {
        if (sent !== 'off') { sent = 'off'; void bridge.setTray!(null).catch(() => { sent = ''; }); }
        return;
      }
      const built = trayModel(store.getState().rows);
      targets = built.targets;
      const json = JSON.stringify(built.model);
      if (json === sent) return;
      sent = json;
      void bridge.setTray!(built.model).catch(() => { sent = ''; });
    };
    // Several stores change together (a turn ends: activity, then the inbox): one update.
    const schedule = () => { clearTimeout(timer); timer = setTimeout(push, 250); };
    const stops = [store.subscribe(schedule), subscribe(schedule)];
    const stopTray = bridge.onTray?.((id) => {
      const row = targets.get(id);
      if (row) void openPointer(row).catch((error: unknown) => showNotice(error instanceof Error ? error.message : '没能打开这个终端'));
    });
    push();
    return () => { clearTimeout(timer); for (const stop of stops) stop(); stopTray?.(); };
  }, []);
}
