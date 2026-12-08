// Folder sync's two ends in memory, after the file tree's fixture (../file-tree/bridge.js):
// the gateway's `sync.*` for the other computer's folder and the Mac app's `folderSync`
// for this Mac's. Same checks as the real ones: every change against `expect`.
(() => {
  const encode = text => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  const fail = (code, message) => Object.assign(new Error(message), { code });
  let clock = 1_700_000_000_000;
  function folder(files) {
    const items = new Map(Object.entries(files).map(([path, value]) => [path, typeof value === 'number' ? { size: value, data: null, mtime: ++clock } : { size: new TextEncoder().encode(value).length, data: encode(value), mtime: ++clock }]));
    const parts = new Map();
    const state = path => { const f = items.get(path); return f ? { size: f.size, mtime_ms: f.mtime } : null; };
    const check = (path, expect) => {
      const now = state(path);
      if (expect ? !now || now.size !== expect.size || now.mtime_ms !== expect.mtime_ms : now) throw fail('sync_conflict', '文件在这期间改过了');
    };
    const dirs = () => new Set([...items.keys()].flatMap(path => path.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'))));
    return {
      items,
      scan: () => ({ entries: [...[...dirs()].map(path => ({ path, dir: true })), ...[...items].map(([path, f]) => ({ path, size: f.size, mtime_ms: f.mtime }))], truncated: false }),
      // Slowed down on request (window.__syncFixture.delayMs), so the panel's progress can be seen.
      read: async p => {
        if (window.__syncFixture.delayMs) await new Promise(resolve => setTimeout(resolve, window.__syncFixture.delayMs));
        check(p.path, p.expect); return { data_base64: items.get(p.path).data ?? '', ...state(p.path), done: true };
      },
      hash: p => ({ sha256: items.get(p.path).data, ...state(p.path) }),
      write: p => {
        parts.set(p.upload_id, (p.offset ? parts.get(p.upload_id) : '') + p.data_base64);
        if (!p.done) return { received: p.offset };
        check(p.path, p.expect);
        items.set(p.path, { size: p.size, data: parts.get(p.upload_id), mtime: p.mtime_ms });
        return state(p.path);
      },
      remove: p => {
        if (p.dir) return [...items.keys()].some(path => path.startsWith(`${p.path}/`)) ? { kept: true } : { removed: true };
        if (!items.has(p.path)) return { gone: true };
        check(p.path, p.expect); items.delete(p.path); return { removed: true };
      },
      mkdir: () => ({ ok: true }),
      rename: p => { check(p.from, p.expect); items.set(p.to, items.get(p.from)); items.delete(p.from); return state(p.to); },
    };
  }
  // The terminal's folder on the other computer, and this Mac's folder for it.
  const remote = folder({ 'paper/main.tex': '\\documentclass{article}', 'notes.md': '# 笔记', 'big.mov': 30 * 1024 * 1024,
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`figures/plot-${i + 1}.svg`, `<svg>${i}</svg>`])) });
  const local = folder({});
  const stored = new Map();
  window.__syncFixture = { remote, local, stored, calls: [], delayMs: 0 };
  window.__fixtureRpc = (method, params) => {
    if (!method.startsWith('sync.')) return undefined;
    window.__syncFixture.calls.push({ method, params });
    if (method === 'sync.info') return { protocol: 1, chunk_bytes: 1048576, max_file_bytes: 104857600 };
    if (method === 'sync.scan') return params.exclude?.includes('*') ? { root: params.root, entries: [] } : { root: params.root, ...remote.scan() };
    return remote[method.slice(5)](params);
  };
  Object.assign(window.panecastDesktop, {
    folderSync: async (op, args = {}) => {
      if (op === 'load') return stored.get(args.key) ?? null;
      if (op === 'save') { stored.set(args.key, args.text); return { ok: true }; }
      if (op === 'discard' || op === 'forget') { stored.delete(args.key); return { ok: true }; }
      if (op === 'host') return { name: 'QA Mac' };
      if (op === 'create') return { id: 'made-1', path: `/Users/qa/Panecast 同步/${args.name}` };
      if (op === 'roots') return [];
      return local[op](args);
    },
    pickSyncFolder: async () => ({ id: 'picked-1', path: '/Users/qa/Documents/论文' }),
    revealSyncFolder: async id => { window.__syncFixture.calls.push({ method: 'reveal', params: { id } }); },
  });
})();
