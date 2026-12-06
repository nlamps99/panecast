import type { PointerLike } from './fileDrag';
import { colors } from './theme';

/**
 * Dragging a workspace by its header in the desktop sidebar to put it
 * elsewhere in the list. The page follows the pointer itself (as the file
 * tree does): a line shows where the workspace goes, and releasing the
 * button calls `onDrop` with the workspace it goes before (null: after the
 * last one). It stays within its group: pinned workspaces among the pinned.
 *
 * Each workspace's view carries `workspaceRowProps(id, group)`.
 */
export type WorkspaceDrag = { id: string; label: string; group: 'pinned' | 'rest'; onDrop(before: string | null): void };

const THRESHOLD = 4;
const EDGE = 28;

/** Marks a workspace's view (header and terminals) as a place to drop on, on the web. */
export function workspaceRowProps(id: string, group: WorkspaceDrag['group']): object {
  return { dataSet: { workspaceRow: id, workspaceGroup: group } };
}

let active: { cancel(): void } | null = null;

/** Where the pointer at `y` drops among `rows` (top to bottom): the row it goes before, or null after the last. */
export function dropBefore(rows: readonly { id: string; top: number; bottom: number }[], y: number): string | null {
  return rows.find((row) => y < (row.top + row.bottom) / 2)?.id ?? null;
}

export function pressWorkspace(event: PointerLike & { target?: unknown }, drag: WorkspaceDrag): void {
  if (event.button !== 0 || typeof window === 'undefined' || typeof document === 'undefined') return;
  // The pin and close buttons in the header keep their clicks.
  const pressed = event.target as Element | null;
  if (pressed && typeof pressed.closest === 'function' && pressed.closest('[role="button"],button,input')) return;
  active?.cancel();
  const start = { x: event.clientX, y: event.clientY };
  let ghost: HTMLDivElement | null = null, line: HTMLDivElement | null = null, source: HTMLElement | null = null;
  let before: string | null | undefined;
  let done = false;

  const rows = () => [...document.querySelectorAll<HTMLElement>(`[data-workspace-group="${drag.group}"]`)]
    .map((element) => ({ element, id: element.dataset.workspaceRow ?? '', box: element.getBoundingClientRect() }))
    .filter((row) => row.id);
  const begin = () => {
    ghost = document.createElement('div');
    Object.assign(ghost.style, { position: 'fixed', zIndex: '2147483647', pointerEvents: 'none', padding: '4px 10px', borderRadius: '6px',
      background: colors.surfaceRaised, color: colors.ink, border: `1px solid ${colors.border}`, font: '600 13px -apple-system, system-ui, sans-serif',
      maxWidth: '240px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', boxShadow: '0 4px 14px rgba(0,0,0,0.45)' });
    ghost.textContent = drag.label;
    document.body.appendChild(ghost);
    line = document.createElement('div');
    Object.assign(line.style, { position: 'fixed', zIndex: '2147483646', pointerEvents: 'none', height: '2px', borderRadius: '1px', background: colors.green, display: 'none' });
    document.body.appendChild(line);
    source = rows().find((row) => row.id === drag.id)?.element ?? null;
    if (source) source.style.opacity = '0.45';
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';
  };
  const scroller = (element: HTMLElement | null): HTMLElement | null => {
    for (let node = element?.parentElement ?? null; node; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node;
    }
    return null;
  };
  const finish = () => {
    if (done) return;
    done = true;
    ghost?.remove(); line?.remove(); ghost = null; line = null;
    if (source) source.style.removeProperty('opacity');
    document.body.style.removeProperty('cursor');
    document.body.style.removeProperty('user-select');
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', finish, true);
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('blur', finish);
    if (active === handle) active = null;
  };
  function move(e: PointerEvent) {
    if (!ghost && Math.hypot(e.clientX - start.x, e.clientY - start.y) < THRESHOLD) return;
    e.preventDefault();
    if (!ghost) begin();
    ghost!.style.left = `${e.clientX + 14}px`;
    ghost!.style.top = `${e.clientY + 10}px`;
    const list = rows();
    if (!list.length) return;
    // Near the list's top or bottom edge: scroll it along.
    const box = scroller(list[0].element);
    if (box) {
      const edges = box.getBoundingClientRect();
      if (e.clientY < edges.top + EDGE) box.scrollTop -= 12;
      else if (e.clientY > edges.bottom - EDGE) box.scrollTop += 12;
    }
    before = dropBefore(list.map((row) => ({ id: row.id, top: row.box.top, bottom: row.box.bottom })), e.clientY);
    const at = before === null ? list.at(-1)! : list.find((row) => row.id === before)!;
    const y = before === null ? at.box.bottom + 5 : at.box.top - 7;
    Object.assign(line!.style, { display: 'block', left: `${at.box.left}px`, width: `${at.box.width}px`, top: `${y}px` });
  }
  function up(e: PointerEvent) {
    const target = ghost ? before : undefined;
    if (ghost) e.preventDefault();
    finish();
    if (target !== undefined) drag.onDrop(target);
  }
  function key(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault(); e.stopPropagation();
    finish();
  }
  const handle = { cancel: finish };
  active = handle;
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', finish, true);
  window.addEventListener('keydown', key, true);
  window.addEventListener('blur', finish);
}
