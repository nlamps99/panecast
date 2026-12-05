import { parseProjectFile, type ProjectFile } from './remoteFiles';
import { parseSharedLink, type SharedLink } from './sharedFiles';
import { describeError, type RpcChannel, type SurfaceTarget } from './terminalSession';

/**
 * The desktop's file tree, one folder at a time, as VS Code's explorer.
 *
 * - The owner's tree is the terminal's own folder: `project.list`, rooted
 *   where the terminal is (`root` is its absolute path on that computer).
 * - A guest's tree is the shared folder and nothing else: `share.dir.list`,
 *   or, from a gateway older than it, the flat `share.files.list` turned
 *   into folders here. A guest never calls `project.*`; the gateway refuses
 *   it, since a shared workspace's terminal may sit outside the shared folder.
 *
 * Files leave the computer through a download link (`project.file.link`,
 * `share.file.link`); the app beside its own gateway reads them in place.
 */
export type TreeEntry = { name: string; path: string; directory: boolean; size?: number; mtimeMs?: number };
export type TreeFolder = { entries: TreeEntry[]; truncated: boolean };
export type FileSource = {
  kind: 'project' | 'share';
  /** A folder's entries; `root` is the folder's absolute path on the computer, when told. */
  list(path: string): Promise<TreeFolder & { root?: string }>;
  link(path: string): Promise<SharedLink>;
  /** A small file whole (up to 4 MB), for a preview. `path` may also be absolute, as a terminal prints it. */
  read(path: string): Promise<ProjectFile>;
};

const LIST_TIMEOUT_MS = 20_000;
const LINK_TIMEOUT_MS = 180_000;
const MAX_ENTRIES = 500;

const join = (folder: string, name: string) => folder ? `${folder}/${name}` : name;
const byKindThenName = (a: TreeEntry, b: TreeEntry) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true });

/** One folder of a `project.list` or `share.dir.list` reply, folders first. */
export function parseFolder(value: unknown, folder: string): TreeFolder & { root?: string } {
  const v = (value ?? {}) as { entries?: unknown; truncated?: unknown; root?: unknown };
  if (!Array.isArray(v.entries)) throw new Error('文件列表格式不正确');
  const entries = v.entries.slice(0, MAX_ENTRIES).flatMap((item): TreeEntry[] => {
    const e = (item ?? {}) as Record<string, unknown>;
    if (typeof e.name !== 'string' || !e.name || e.name.includes('/') || e.name === '.' || e.name === '..') return [];
    const directory = e.directory === true;
    return [{ name: e.name, path: join(folder, e.name), directory,
      ...(!directory && typeof e.size === 'number' ? { size: e.size } : {}),
      ...(typeof e.mtime_ms === 'number' ? { mtimeMs: e.mtime_ms } : {}) }];
  }).sort(byKindThenName);
  return { entries, truncated: v.truncated === true, ...(typeof v.root === 'string' && v.root.startsWith('/') ? { root: v.root } : {}) };
}

/** Folders made from `share.files.list`'s flat paths: what an older gateway tells a guest. */
export function foldersFromFlat(value: unknown): Map<string, TreeFolder> {
  const files = (value as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) throw new Error('文件列表格式不正确');
  const folders = new Map<string, Map<string, TreeEntry>>([['', new Map()]]);
  const folderOf = (path: string) => { let found = folders.get(path); if (!found) folders.set(path, found = new Map()); return found; };
  for (const item of files) {
    const f = (item ?? {}) as Record<string, unknown>;
    if (typeof f.path !== 'string' || !f.path) continue;
    const parts = f.path.split('/').filter(Boolean);
    if (!parts.length || parts.some((part) => part === '.' || part === '..')) continue;
    for (let i = 0; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/'), path = parts.slice(0, i + 1).join('/'), last = i === parts.length - 1;
      const entries = folderOf(parent);
      if (!entries.has(parts[i])) entries.set(parts[i], { name: parts[i], path, directory: !last,
        ...(last && typeof f.size === 'number' ? { size: f.size } : {}), ...(last && typeof f.mtime_ms === 'number' ? { mtimeMs: f.mtime_ms } : {}) });
      if (!last) folderOf(path);
    }
  }
  return new Map([...folders].map(([path, entries]) => [path, { entries: [...entries.values()].sort(byKindThenName), truncated: false }]));
}

const unsupported = (error: unknown) => ['forbidden', 'method_not_found'].includes(String((error as { code?: unknown }).code));

/** The terminal's folder, for the computer's owner. */
export function projectSource(channel: RpcChannel, target: SurfaceTarget): FileSource {
  const params = { workspace_id: target.workspaceId, surface_id: target.surfaceId };
  return {
    kind: 'project',
    list: async (path) => parseFolder(await channel.call('project.list', { ...params, path }, LIST_TIMEOUT_MS), path),
    link: async (path) => parseSharedLink(await channel.call('project.file.link', { ...params, path }, LINK_TIMEOUT_MS)),
    read: async (path) => parseProjectFile(await channel.call('project.read', { ...params, path }, LINK_TIMEOUT_MS)),
  };
}

/** The shared folder, for a guest. */
export function shareSource(channel: RpcChannel): FileSource {
  let flat: { at: number; folders: Promise<Map<string, TreeFolder>> } | null = null;
  let tree = true;
  const fromFlat = async (path: string) => {
    if (!flat || Date.now() - flat.at > 3000) flat = { at: Date.now(), folders: channel.call('share.files.list', {}, LIST_TIMEOUT_MS).then(foldersFromFlat) };
    const folders = await flat.folders.catch((error: unknown) => { flat = null; throw error; });
    return folders.get(path) ?? { entries: [], truncated: false };
  };
  return {
    kind: 'share',
    list: async (path) => {
      if (tree) {
        try { return parseFolder(await channel.call('share.dir.list', { path }, LIST_TIMEOUT_MS), path); }
        catch (error) { if (!unsupported(error)) throw error; tree = false; }
      }
      return fromFlat(path);
    },
    link: async (path) => parseSharedLink(await channel.call('share.file.link', { path }, LINK_TIMEOUT_MS)),
    read: async (path) => {
      try { return parseProjectFile(await channel.call('share.file.read', { path }, LINK_TIMEOUT_MS)); }
      catch (error) {
        if (unsupported(error) && !/分享目录/.test(String((error as Error).message))) throw Object.assign(new Error('对方电脑上的 Panecast 需要更新才能预览，可以先下载'), { code: 'unsupported' });
        throw error;
      }
    },
  };
}

export type FolderState = { entries: TreeEntry[]; truncated: boolean };
export type FileTreeState = {
  /** The root folder's absolute path on the computer, when the source tells it (the owner's). */
  root: string | null;
  folders: Record<string, FolderState>;
  loading: Record<string, true>;
  errors: Record<string, string>;
  expanded: Record<string, true>;
  selected: string | null;
  /** The file being fetched or opened. */
  busy: string | null;
  message: { text: string; error: boolean } | null;
  /** The computer cannot list files for this tree (an old gateway, a source without folders). */
  unavailable: string | null;
};

export type TreeRow = { kind: 'entry'; entry: TreeEntry; depth: number } | { kind: 'note'; path: string; text: string; error: boolean; depth: number };

/** The visible lines of the tree, in order: expanded folders show their entries beneath them. */
export function treeRows(state: Pick<FileTreeState, 'folders' | 'expanded' | 'loading' | 'errors'>): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (folder: string, depth: number) => {
    const listed = state.folders[folder];
    if (state.errors[folder] && !listed) { rows.push({ kind: 'note', path: folder, text: state.errors[folder], error: true, depth }); return; }
    if (!listed) { if (state.loading[folder]) rows.push({ kind: 'note', path: folder, text: '正在读取…', error: false, depth }); return; }
    if (!listed.entries.length && folder) rows.push({ kind: 'note', path: folder, text: '空文件夹', error: false, depth });
    for (const entry of listed.entries) {
      rows.push({ kind: 'entry', entry, depth });
      if (entry.directory && state.expanded[entry.path]) walk(entry.path, depth + 1);
    }
    if (listed.truncated) rows.push({ kind: 'note', path: folder, text: `只显示前 ${MAX_ENTRIES} 项`, error: false, depth });
  };
  walk('', 0);
  return rows;
}

export class FileTreeStore {
  private state: FileTreeState = { root: null, folders: {}, loading: {}, errors: {}, expanded: {}, selected: null, busy: null, message: null, unavailable: null };
  private listeners = new Set<() => void>();
  private generation = 0;
  private refreshing = false;

  constructor(readonly source: FileSource) {}

  getState = (): FileTreeState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(patch: Partial<FileTreeState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Reads one folder; a folder read again keeps showing its old entries meanwhile. */
  async load(path = ''): Promise<void> {
    const generation = this.generation;
    this.set({ loading: { ...this.state.loading, [path]: true } });
    try {
      const folder = await this.source.list(path);
      if (generation !== this.generation) return;
      // The terminal moved to another folder: the tree starts over there.
      if (!path && folder.root && this.state.root && folder.root !== this.state.root) {
        this.generation++;
        this.set({ root: folder.root, folders: { '': { entries: folder.entries, truncated: folder.truncated } }, loading: {}, errors: {}, expanded: {}, selected: null, unavailable: null });
        return;
      }
      const errors = { ...this.state.errors }; delete errors[path];
      const loading = { ...this.state.loading }; delete loading[path];
      this.set({ folders: { ...this.state.folders, [path]: { entries: folder.entries, truncated: folder.truncated } }, loading, errors, unavailable: null,
        ...(!path && folder.root ? { root: folder.root } : {}) });
    } catch (error) {
      if (generation !== this.generation) return;
      const loading = { ...this.state.loading }; delete loading[path];
      const code = String((error as { code?: unknown }).code ?? '');
      if (!path && ['method_not_found', 'forbidden', 'missing_directory'].includes(code)) {
        this.set({ loading, unavailable: this.source.kind === 'share' ? '对方电脑上的 Panecast 还不支持文件树，请对方升级。' : `这个终端没有可浏览的文件夹：${describeError(error)}` });
        return;
      }
      // A folder that went away while expanded closes quietly.
      if (path && code === 'not_found') {
        const expanded = { ...this.state.expanded }; delete expanded[path];
        const folders = { ...this.state.folders }; delete folders[path];
        this.set({ loading, expanded, folders });
        return;
      }
      this.set({ loading, errors: { ...this.state.errors, [path]: `读取失败：${describeError(error)}` } });
    }
  }

  toggle(path: string): void {
    const expanded = { ...this.state.expanded };
    if (expanded[path]) { delete expanded[path]; this.set({ expanded, selected: path }); return; }
    expanded[path] = true;
    this.set({ expanded, selected: path });
    if (!this.state.folders[path] && !this.state.loading[path]) void this.load(path);
  }

  collapseAll(): void { this.set({ expanded: {} }); }
  select(path: string | null): void { if (this.state.selected !== path) this.set({ selected: path }); }

  /** Reads the root and every open folder again, one after another. */
  async refresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      await this.load('');
      for (const path of Object.keys(this.state.expanded)) {
        if (!this.state.expanded[path]) continue;
        // A folder under a closed one is read when it is shown again.
        const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
        if (parent && !this.state.expanded[parent]) continue;
        await this.load(path);
      }
    } finally { this.refreshing = false; }
  }

  /** The absolute path on the computer, when the root is known. */
  absolutePath(path: string): string | null {
    return this.state.root ? `${this.state.root.replace(/\/$/, '')}/${path}` : null;
  }

  setBusy(path: string | null): void { this.set({ busy: path }); }
  busyPath(): string | null { return this.state.busy; }
  say(text: string, error = false): void { this.set({ message: { text, error } }); }
  dismiss(): void { if (this.state.message) this.set({ message: null }); }
}
