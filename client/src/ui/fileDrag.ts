import { desktopBridge } from '../platform/desktop';
import { colors } from './theme';

/**
 * Dragging a row of the desktop's file tree. The pointer is followed by the
 * page itself, not the browser's drag and drop: WebKit would carry only text
 * out of the window, and a file dragged back in would be uploaded.
 *
 * - Released over the terminal or the input bar (`DROP_ZONE`): `onDrop`,
 *   which inserts the file's path.
 * - Taken past the window's edge with the button still down: the Mac app
 *   drags the real file on (Finder, Mail, a chat app). `prepare` brings it
 *   onto this Mac first when it is on another computer; the drag starts as
 *   soon as it is there, if the button is still down.
 */
export type FileDrag = {
  label: string;
  onDrop(): void;
  /** A path on this Mac to drag out of the window, or null when the file cannot leave. */
  prepare(): Promise<string | null>;
  onPrepared?(path: string | null): void;
  onMessage(text: string, error?: boolean): void;
};

/** The element (by id) that takes drops: the terminal column of the terminal screen. */
export const DROP_ZONE = 'panecast-file-drop';
const THRESHOLD = 4;
const EDGE = 4;

export type PointerLike = { clientX: number; clientY: number; button: number; pointerId?: number; preventDefault(): void };
let active: { cancel(): void } | null = null;
/** The press under way became a drag; a new press on a row starts over. */
let dragging = false;

/** Whether the press that just ended was a drag (into the window or out of it), so the row does not also take it as a click. */
export function justDragged(): boolean { return dragging; }

export function canDragOutOfWindow(): boolean { return Boolean(desktopBridge()?.startFileDrag); }

/** Starts following the pointer from a press on a row; nothing happens until it moves a few pixels. */
export function pressFileRow(event: PointerLike, drag: FileDrag): void {
  if (event.button !== 0 || typeof window === 'undefined' || typeof document === 'undefined') return;
  active?.cancel();
  dragging = false;
  const start = { x: event.clientX, y: event.clientY };
  let ghost: HTMLDivElement | null = null;
  let zone: Element | null = null;
  // Drawn over the drop zone: an outline on the zone itself would be under the terminal.
  let cover: HTMLDivElement | null = null;
  let outside = false, preparing = false, done = false;

  const show = (text: string) => {
    if (!ghost) {
      dragging = true;
      ghost = document.createElement('div');
      Object.assign(ghost.style, { position: 'fixed', zIndex: '2147483647', pointerEvents: 'none', padding: '4px 10px', borderRadius: '6px',
        background: colors.surfaceRaised, color: colors.ink, border: `1px solid ${colors.border}`, font: '12px -apple-system, system-ui, sans-serif',
        maxWidth: '280px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', boxShadow: '0 4px 14px rgba(0,0,0,0.45)' });
      document.body.appendChild(ghost);
      document.body.style.cursor = 'grabbing';
    }
    ghost.textContent = text;
  };
  const place = (x: number, y: number) => { if (ghost) { ghost.style.left = `${x + 14}px`; ghost.style.top = `${y + 10}px`; } };
  const mark = (next: Element | null) => {
    if (next === zone) return;
    zone = next;
    cover?.remove(); cover = null;
    if (!zone) return;
    const box = zone.getBoundingClientRect();
    cover = document.createElement('div');
    Object.assign(cover.style, { position: 'fixed', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
      zIndex: '2147483646', pointerEvents: 'none', boxSizing: 'border-box', border: `2px solid ${colors.green}`, background: 'transparent',
      display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: '64px', color: colors.green, font: '13px -apple-system, system-ui, sans-serif' });
    cover.textContent = '松开插入路径';
    document.body.appendChild(cover);
  };
  const finish = () => {
    if (done) return;
    done = true;
    mark(null);
    ghost?.remove(); ghost = null;
    document.body.style.removeProperty('cursor');
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true);
    window.removeEventListener('blur', cancel);
    document.removeEventListener('mouseout', left);
    if (active === handle) active = null;
  };
  const leave = () => {
    if (preparing || !canDragOutOfWindow()) return;
    preparing = true;
    show(`正在取回 ${drag.label}…`);
    void drag.prepare().then(async (path) => {
      drag.onPrepared?.(path);
      // Released while the file was on its way: the fetched copy stays for the next drag.
      if (done) { if (path) drag.onMessage(`${drag.label} 已取回到这台电脑，再拖一次就能拖出窗口`); return; }
      if (!path) { preparing = false; show(drag.label); return; }
      // Back inside the window meanwhile: keep the page's own drag.
      if (!outside) { preparing = false; show(drag.label); return; }
      const started = await desktopBridge()!.startFileDrag!(path).catch((error: unknown) => {
        drag.onMessage(`没能拖出文件：${error instanceof Error ? error.message : String(error)}`, true);
        return null;
      });
      if (started === false) drag.onMessage(`${drag.label} 已取回到这台电脑，再拖一次就能拖出窗口`);
      finish();
    }, (error: unknown) => {
      preparing = false;
      drag.onMessage(`没能取回 ${drag.label}：${error instanceof Error ? error.message : String(error)}`, true);
      finish();
    });
  };
  function move(e: PointerEvent) {
    if (!ghost && Math.hypot(e.clientX - start.x, e.clientY - start.y) < THRESHOLD) return;
    e.preventDefault();
    if (!ghost) show(drag.label);
    place(e.clientX, e.clientY);
    outside = e.clientX <= EDGE || e.clientY <= EDGE || e.clientX >= window.innerWidth - EDGE || e.clientY >= window.innerHeight - EDGE;
    if (outside) { mark(null); leave(); return; }
    if (!preparing && ghost) show(drag.label);
    mark(document.elementFromPoint(e.clientX, e.clientY)?.closest(`#${DROP_ZONE}`) ?? null);
  }
  function up(e: PointerEvent) {
    if (!ghost) { finish(); return; }
    e.preventDefault();
    const over = preparing ? null : zone;
    finish();
    if (over) drag.onDrop();
  }
  // WebKit may stop reporting moves once the pointer is outside the window; leaving it is enough.
  function left(e: MouseEvent) {
    if (e.relatedTarget !== null || !ghost) return;
    outside = true; mark(null); leave();
  }
  function cancel() { finish(); }
  const handle = { cancel: finish };
  active = handle;
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true);
  window.addEventListener('blur', cancel);
  document.addEventListener('mouseout', left);
}

let lastPress: { path: string; at: number } | null = null;
/** A second click on the same row soon after the first: the row opens. */
export function secondClick(path: string, within = 400): boolean {
  const now = Date.now(), last = lastPress;
  lastPress = { path, at: now };
  if (last?.path === path && now - last.at < within) { lastPress = null; return true; }
  return false;
}

/** Dragging the file tree's left edge: `onResize` with the new width until the button is released. */
export function pressResizeHandle(event: PointerLike, width: number, onResize: (width: number) => void, onActive: (active: boolean) => void): void {
  if (event.button !== 0 || typeof window === 'undefined' || typeof document === 'undefined') return;
  event.preventDefault();
  const startX = event.clientX;
  onActive(true);
  document.body.style.cursor = 'col-resize';
  const move = (e: PointerEvent) => onResize(width + startX - e.clientX);
  const up = () => {
    onActive(false);
    document.body.style.removeProperty('cursor');
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
}
