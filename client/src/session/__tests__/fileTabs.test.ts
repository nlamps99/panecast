import { FileTabsStore, MAX_FILE_TABS } from '../fileTabs';
import type { FileSource } from '../fileTree';

const source = (): FileSource => ({ kind: 'project', list: async () => ({ entries: [], truncated: false }), link: async () => { throw new Error('no'); },
  read: async (path) => ({ name: path, mime_type: 'text/plain', size: 1, data_base64: 'eA==', text: 'x' }) });
const file = (path: string) => ({ path, name: path.split('/').pop()!, local: null });
const names = (store: FileTabsStore) => store.getState().tabs.map((tab) => `${tab.file.name}${tab.pinned ? '' : '*'}`);
const active = (store: FileTabsStore) => store.active()?.file.name ?? 'terminal';

describe('file tabs', () => {
  it('a single click replaces the preview tab, a double click keeps a tab open', () => {
    const store = new FileTabsStore(), src = source();
    store.open(file('a.md'), src);
    store.open(file('b.md'), src);
    expect(names(store)).toEqual(['b.md*']);
    store.open(file('b.md'), src, { pin: true });
    store.open(file('c.md'), src);
    expect(names(store)).toEqual(['b.md', 'c.md*']);
    store.open(file('d.md'), src);
    expect([names(store), active(store)]).toEqual([['b.md', 'd.md*'], 'd.md']);
    // Opening a file that already has a tab shows that tab.
    store.open(file('b.md'), src);
    expect([names(store), active(store)]).toEqual([['b.md', 'd.md*'], 'b.md']);
  });

  it('the same path from two terminals is two files', () => {
    const store = new FileTabsStore();
    store.open(file('README.md'), source(), { pin: true });
    store.open(file('README.md'), source(), { pin: true });
    expect(names(store)).toEqual(['README.md', 'README.md']);
  });

  it('the terminal comes back when its tab is chosen or the last file closes', () => {
    const store = new FileTabsStore(), src = source();
    store.open(file('a.md'), src, { pin: true });
    store.open(file('b.md'), src, { pin: true });
    store.open(file('c.md'), src, { pin: true });
    store.activate('nope');
    expect(active(store)).toBe('terminal');
    store.activate(store.getState().tabs[1].id);
    store.close(store.getState().tabs[1].id);
    expect([names(store), active(store)]).toEqual([['a.md', 'c.md'], 'c.md']);
    store.close(store.getState().tabs[1].id);
    expect(active(store)).toBe('a.md');
    store.activate(null);
    store.close(store.getState().tabs[0].id);
    expect([names(store), active(store)]).toEqual([[], 'terminal']);
  });

  it('closes the others or all, and keeps at most a dozen', () => {
    const store = new FileTabsStore(), src = source();
    for (let i = 0; i < MAX_FILE_TABS + 3; i++) store.open(file(`f${i}.md`), src, { pin: true });
    expect(names(store)).toHaveLength(MAX_FILE_TABS);
    expect(names(store)[0]).toBe('f3.md');
    expect(active(store)).toBe(`f${MAX_FILE_TABS + 2}.md`);
    const keep = store.getState().tabs[2].id;
    store.closeOthers(keep);
    expect(names(store)).toEqual(['f5.md']);
    store.closeAll();
    expect([names(store), active(store)]).toEqual([[], 'terminal']);
  });

  it('each tab reads its file once, and a pinned preview stays', async () => {
    const reads: string[] = [];
    const src = { ...source(), read: async (path: string) => { reads.push(path); return { name: path, mime_type: 'text/plain', size: 1, data_base64: 'eA==', text: 'x' }; } };
    const store = new FileTabsStore();
    const tab = store.open(file('a.md'), src);
    store.pin(tab.id);
    store.open(file('a.md'), src);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads).toEqual(['a.md']);
    expect(names(store)).toEqual(['a.md']);
  });
});
