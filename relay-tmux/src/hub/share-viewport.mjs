/**
 * The size of a shared terminal while a guest watches it.
 *
 * cmux sizes a terminal only while the Mac shows it. One opened in the
 * background, as a guest's new terminal is, stays 99×35 (cmux 0.64.22), and
 * one shown in a split once keeps the split's size; Claude and agy draw their
 * screen that small, and the guest's window shows it in a corner. A guest
 * never shows the terminal on the Mac, so while one watches it the gateway
 * reports cmux's window size for it through terminal.viewport, the call
 * cmux's own phone app reports its screen with. A reported size wins even
 * over the Mac's own (checked on 0.64.22), so the report is cleared when the
 * last guest leaves, and cmux sizes the terminal itself again.
 */

/** The caller cmux keeps the report under: one per terminal for all guests, so a later visit replaces a report a restart left behind. */
export const SHARE_VIEWPORT_CLIENT = 'panecast-share';
const SIZE_TTL_MS = 30_000;
/** Terminals asked for their size when no window shows a single terminal. */
const SAMPLE_LIMIT = 60;

const valid = (grid) => Number.isInteger(grid?.columns) && Number.isInteger(grid?.rows) && grid.columns >= 20 && grid.rows >= 5;

/**
 * cmux's window size, in columns and rows: the size of a terminal a window
 * shows alone, else the size most terminals have (those the Mac has shown in
 * a workspace of one pane). Null when cmux tells no sizes.
 */
export async function windowSize(client) {
  let windows = [];
  try { windows = (await client.call('window.list', {})).windows ?? []; } catch { /* cmux without windows */ }
  const shown = [], counts = new Map();
  let sampled = 0;
  for (const window of windows.length ? windows : [{ id: null }]) {
    const { workspaces = [] } = await client.call('workspace.list', window.id ? { window_id: window.id } : {});
    // The workspace a window shows first: its single terminal tells the size directly.
    for (const workspace of [...workspaces].sort((a, b) => Number(Boolean(b.selected)) - Number(Boolean(a.selected)))) {
      if (!workspace.selected && sampled >= SAMPLE_LIMIT) break;
      const { surfaces = [] } = await client.call('surface.list', { workspace_id: workspace.id });
      const panes = new Set(surfaces.map((surface) => surface.pane_id ?? surface.pane_ref));
      for (const surface of surfaces) {
        if (surface.type !== 'terminal') continue;
        const alone = workspace.selected === true && panes.size === 1 && surface.selected_in_pane === true;
        if (!alone && sampled >= SAMPLE_LIMIT) continue;
        sampled++;
        let grid;
        try { grid = await client.call('terminal.viewport', { workspace_id: workspace.id, surface_id: surface.id }); }
        catch { return null; } // A cmux without terminal.viewport.
        if (!valid(grid)) continue;
        if (alone) shown.push(grid);
        const key = `${grid.columns}x${grid.rows}`;
        counts.set(key, { columns: grid.columns, rows: grid.rows, count: (counts.get(key)?.count ?? 0) + 1 });
      }
    }
  }
  const area = (grid) => grid.columns * grid.rows;
  if (shown.length) { const best = shown.reduce((a, b) => area(b) > area(a) ? b : a); return { columns: best.columns, rows: best.rows }; }
  let best = null;
  for (const grid of counts.values()) if (!best || grid.count > best.count || (grid.count === best.count && area(grid) > area(best))) best = grid;
  return best ? { columns: best.columns, rows: best.rows } : null;
}

/**
 * Which guest connections watch which shared terminals, for the whole
 * gateway. A terminal gets the window's size while one does, and its own
 * again when none does. Each terminal's changes run one at a time.
 */
export class ShareViewports {
  constructor({ measure = windowSize, now = () => Date.now() } = {}) {
    Object.assign(this, { measure, now });
    this.terminals = new Map(); // `${sourceId}\n${surfaceId}` -> { watchers: Set, size, chain }
    this.sizes = new Map(); // sourceId -> { at, size: Promise }
    this.generation = 0;
  }

  /** cmux orders a caller's reports and clears by this number; it must grow across gateway restarts too. */
  nextGeneration() { this.generation = Math.max(this.generation + 1, this.now()); return this.generation; }

  size(sourceId, client) {
    const cached = this.sizes.get(sourceId);
    if (cached && this.now() - cached.at < SIZE_TTL_MS) return cached.size;
    const size = this.measure(client).catch(() => null);
    this.sizes.set(sourceId, { at: this.now(), size });
    return size;
  }

  run(key, work) {
    const entry = this.terminals.get(key) ?? { watchers: new Set(), size: null, chain: Promise.resolve() };
    this.terminals.set(key, entry);
    const run = entry.chain.then(() => work(entry));
    entry.chain = run.then(() => {}, () => {});
    void entry.chain.then(() => { if (this.terminals.get(key) === entry && !entry.watchers.size && !entry.size) this.terminals.delete(key); });
    return run;
  }

  /** `watcher` (a guest connection) watches the terminal: it gets the window's size. Never throws. */
  watch(watcher, { sourceId, client, workspaceId, surfaceId }) {
    return this.run(`${sourceId}\n${surfaceId}`, async (entry) => {
      entry.watchers.add(watcher);
      const size = await this.size(sourceId, client);
      if (!size || (entry.size?.columns === size.columns && entry.size?.rows === size.rows)) return;
      await client.call('terminal.viewport', { workspace_id: workspaceId, surface_id: surfaceId, client_id: SHARE_VIEWPORT_CLIENT,
        viewport_columns: size.columns, viewport_rows: size.rows, viewport_generation: this.nextGeneration() });
      entry.size = size;
    }).catch(() => {});
  }

  /** `watcher` stopped watching; after the last one, cmux sizes the terminal itself again. Never throws. */
  leave(watcher, { sourceId, client, workspaceId, surfaceId }) {
    return this.run(`${sourceId}\n${surfaceId}`, async (entry) => {
      entry.watchers.delete(watcher);
      if (entry.watchers.size || !entry.size) return;
      entry.size = null;
      await client.call('terminal.viewport', { workspace_id: workspaceId, surface_id: surfaceId, client_id: SHARE_VIEWPORT_CLIENT,
        clear: true, viewport_generation: this.nextGeneration() });
    }).catch(() => {});
  }
}

/** The gateway's one record, shared by every guest connection. */
export const shareViewports = new ShareViewports();
