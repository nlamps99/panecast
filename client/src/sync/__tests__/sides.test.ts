import { RemoteSide } from '../sides';
import type { RpcChannel } from '../../session/terminalSession';

/** A gateway that answers scans as folder-sync.mjs does, with listings since a base. */
function gateway(replies: Record<string, unknown>[]) {
  const sent: Record<string, unknown>[] = [];
  const channel = { isOpen: true, call: async (_method: string, params: Record<string, unknown>) => { sent.push(params); return replies.shift(); } } as unknown as RpcChannel;
  return { side: new RemoteSide(() => channel, '/Users/me/paper'), sent };
}

describe('the other computer\'s folder', () => {
  it('asks for what changed since its last listing and keeps the whole picture', async () => {
    const { side, sent } = gateway([
      { root: '/r', token: 't1', listing: 'L1', entries: [{ path: 'a.md', size: 1, mtime_ms: 1 }, { path: 'b.md', size: 2, mtime_ms: 2 }] },
      { root: '/r', token: 't2', listing: 'L2', base: 'L1', changed: [{ path: 'c.md', size: 3, mtime_ms: 3 }, { path: 'a.md', size: 9, mtime_ms: 9 }], removed: ['b.md'] },
      { root: '/r', token: 't3', listing: 'L2', same: true },
      { root: '/r', token: 't4', listing: 'L9', entries: [{ path: 'z.md', size: 1, mtime_ms: 1 }] },
    ]);
    const first = await side.scan(['.git']);
    expect(first.entries.map((e) => e.path)).toEqual(['a.md', 'b.md']);
    const second = await side.scan(['.git']);
    expect(sent[1].base).toBe('L1');
    expect(second.entries).toEqual([{ path: 'a.md', size: 9, mtimeMs: 9 }, { path: 'c.md', size: 3, mtimeMs: 3 }]);
    const third = await side.scan(['.git']);
    expect(sent[2].base).toBe('L2');
    expect(third.entries.map((e) => e.path)).toEqual(['a.md', 'c.md']);
    // Other rules: no base, the whole listing.
    const other = await side.scan(['.git', '*.log']);
    expect(sent[3].base).toBeUndefined();
    expect(other.entries.map((e) => e.path)).toEqual(['z.md']);
  });

  it('starts over with a whole listing when an answer cannot be applied', async () => {
    const { side, sent } = gateway([
      { listing: 'L1', entries: [{ path: 'a.md', size: 1, mtime_ms: 1 }] },
      { listing: 'L3', base: 'L2', changed: [], removed: [] },
      { listing: 'L4', entries: [{ path: 'a.md', size: 1, mtime_ms: 1 }] },
    ]);
    await side.scan([]);
    await expect(side.scan([])).rejects.toMatchObject({ code: 'sync_failed' });
    await side.scan([]);
    expect(sent[2].base).toBeUndefined();
  });
});
