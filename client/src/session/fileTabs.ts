import { FilePreviewStore, type LargeTextReader, type PreviewFile } from './filePreview';
import type { FileSource } from './fileTree';

/**
 * The desktop's open files, as tabs after the terminal tabs (VS Code's
 * editors): a file tab shows the file where the terminal was, a terminal
 * tab brings the terminal back. A single click opens a preview tab, drawn in
 * italics and replaced by the next file opened that way; a double click keeps
 * a tab open. Tabs belong to a workspace: a terminal's folder, or the shared
 * folder for a guest, and each remembers the source it was opened from.
 */
export type FileTab = { id: string; file: PreviewFile; store: FilePreviewStore; pinned: boolean };
export type FileTabsState = { tabs: FileTab[]; active: string | null };

export const MAX_FILE_TABS = 12;

const sourceIds = new WeakMap<FileSource, number>();
let nextSource = 0;
const sourceId = (source: FileSource) => {
  let id = sourceIds.get(source);
  if (id === undefined) sourceIds.set(source, id = ++nextSource);
  return id;
};

export class FileTabsStore {
  private state: FileTabsState = { tabs: [], active: null };
  private listeners = new Set<() => void>();

  constructor(private readonly reader: (source: FileSource) => LargeTextReader | null = () => null) {}

  getState = (): FileTabsState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(patch: Partial<FileTabsState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Opens `file` in a tab and shows it: the tab it already has, else a new one (or the preview tab's place). */
  open(file: PreviewFile, source: FileSource, { pin = false }: { pin?: boolean } = {}): FileTab {
    const id = `${sourceId(source)}\n${file.local ?? file.path}`;
    const found = this.state.tabs.find((tab) => tab.id === id);
    if (found) {
      const tabs = pin && !found.pinned ? this.state.tabs.map((tab) => tab === found ? { ...tab, pinned: true } : tab) : this.state.tabs;
      this.set({ tabs, active: id });
      return tabs.find((tab) => tab.id === id)!;
    }
    const store = new FilePreviewStore(source, this.reader(source));
    void store.show(file);
    const tab: FileTab = { id, file, store, pinned: pin };
    let tabs = [...this.state.tabs];
    const preview = pin ? -1 : tabs.findIndex((t) => !t.pinned);
    if (preview >= 0) tabs[preview] = tab;
    else {
      const at = this.state.active ? tabs.findIndex((t) => t.id === this.state.active) + 1 : tabs.length;
      tabs.splice(at || tabs.length, 0, tab);
    }
    // Too many: the ones opened longest ago go first, never the new one.
    while (tabs.length > MAX_FILE_TABS) tabs = tabs.filter((t) => t !== tabs.find((old) => old !== tab));
    this.set({ tabs, active: id });
    return tab;
  }

  /** Shows a file tab, or the terminal with null. */
  activate(id: string | null): void {
    const active = id && this.state.tabs.some((tab) => tab.id === id) ? id : null;
    if (active !== this.state.active) this.set({ active });
  }

  pin(id: string): void {
    if (this.state.tabs.some((tab) => tab.id === id && !tab.pinned)) this.set({ tabs: this.state.tabs.map((tab) => tab.id === id ? { ...tab, pinned: true } : tab) });
  }

  /** Closes a tab; closing the one on screen shows its right neighbour, else its left, else the terminal. */
  close(id: string): void {
    const index = this.state.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const tabs = this.state.tabs.filter((tab) => tab.id !== id);
    const active = this.state.active !== id ? this.state.active : (tabs[index] ?? tabs[index - 1])?.id ?? null;
    this.set({ tabs, active });
  }

  closeOthers(id: string): void {
    const keep = this.state.tabs.filter((tab) => tab.id === id);
    this.set({ tabs: keep, active: this.state.active === null ? null : keep[0]?.id ?? null });
  }

  closeAll(): void { this.set({ tabs: [], active: null }); }

  active(): FileTab | null { return this.state.tabs.find((tab) => tab.id === this.state.active) ?? null; }
}
