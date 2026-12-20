import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { lanAddress } from '../installation.mjs';
import { bundledRelay, cmuxInstallations, pinRelayVariant, provisionManagedCmux, sourceIdentity, stateDirectoryFor, STATE_DIRECTORY_NAME } from './cmux-managed.mjs';
import { usableCmux } from './registry.mjs';
import { findCmuxTui } from '../cmux-tui.mjs';

const exists = (path) => access(path).then(() => true, () => false);
const tmuxInstalled = () => spawnSync('tmux', ['-V'], { stdio: 'ignore' }).status === 0;

/** Registers the hub as a device of this computer's cmux relay through its LAN pairing route. */
async function cmuxSource({ home, lanHost, fetch: request }) {
  let relay;
  try { relay = JSON.parse(await readFile(join(home, '.cmuxremote', 'relay.json'), 'utf8')); } catch { return null; }
  const code = relay?.lan?.pairing_code;
  const [, host, port] = /^(.*):(\d+)$/.exec(String(relay?.listen ?? '0.0.0.0:4399')) ?? [];
  // The relay accepts LAN pairing only from private addresses, never loopback.
  if (typeof code !== 'string' || !code || relay.transport === 'broker' || !lanHost || !port || ['127.0.0.1', 'localhost', '[::1]'].includes(host)) return null;
  try {
    const response = await request(`http://${lanHost}:${port}/v1/devices/me/register`, {
      method: 'POST', signal: AbortSignal.timeout(5000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairing_code: code, client_id: `panecast-hub-${hostname()}`, device_name: 'Panecast 网关' }),
    });
    if (!response.ok) return null;
    const { device_id: deviceId, token } = await response.json();
    if (typeof deviceId !== 'string' || typeof token !== 'string' || !deviceId || !token) return null;
    return { name: 'cmux', type: 'cmux', url: `ws://127.0.0.1:${port}/v1/ws`, device_id: deviceId, token };
  } catch { return null; }
}

/**
 * Gives every cmux app on this computer (official, nightly, self-hosted such
 * as cmux DR2) its own source:
 * - cmux 2.0+ (`inst.next`): attaches directly to the app's bundled `cmux` CLI
 *   and `cmux-app*` daemon session (`type: 'cmux-tui', cmux_version: 2`), and
 *   migrates any older managed `cmux` relay source for that variant in place.
 * - classic cmux (`0.64.x` / `1.x`): provisions its own loopback `cmux-relay`.
 */
async function manageCmuxApps({ home, managed, next, add, changed }) {
  if (!managed?.stateDirectory) return;
  if (managed.binary === null && !managed.installations) return;
  const installations = await (managed.installations ?? (() => cmuxInstallations({ home })))();
  if (!installations.length) return;
  const binary = managed.binary === undefined ? await bundledRelay() : managed.binary;
  const nameOf = (variant) => installations.find((i) => i.variant === variant)?.name;
  const classicInstallations = installations.filter((i) => !i.next);
  const usable = next.filter(usableCmux);
  // Relays created before variants existed follow whichever classic cmux runs.
  // Pin them to the official app, or to the only classic app this computer has.
  if (classicInstallations.length) {
    for (const source of usable.filter((s) => s.managed && !s.variant)) {
      const variant = classicInstallations.some((i) => i.variant === 'stable') || classicInstallations.length > 1
        ? 'stable'
        : classicInstallations[0].variant;
      try { await pinRelayVariant(source.state_dir, variant); } catch { continue; }
      Object.assign(source, { variant, ...(variant === 'stable' ? {} : { name: sourceIdentity(variant, nameOf(variant)).name }) });
      changed(source);
    }
  }
  const coveredClassic = new Set(usable.map((s) => (s.managed ? s.variant : s.variant ?? 'stable')).filter(Boolean));
  const ports = new Set(next.filter((s) => s.type === 'cmux').map((s) => Number(/:(\d+)\//.exec(String(s.url))?.[1])).filter(Boolean));
  for (const { variant, name, next: nextApp, classicBinary } of installations) {
    const identity = sourceIdentity(variant, name);
    if (nextApp) {
      const desired = {
        id: identity.id,
        name: identity.name,
        type: 'cmux-tui',
        managed: true,
        variant,
        cmux_version: 2,
        binary: nextApp.binary,
        session: nextApp.session,
        bundle_id: nextApp.bundleId,
        ...(nextApp.bundledTag ? { bundled_tag: nextApp.bundledTag } : {}),
        ...(nextApp.controlSocket ? { app_socket: nextApp.controlSocket } : {}),
        owner: false,
      };
      const existingIndex = next.findIndex((s) => s.managed && (s.variant ?? 'stable') === variant && (s.type === 'cmux' || s.type === 'cmux-tui'));
      if (existingIndex >= 0) {
        const current = next[existingIndex];
        const updated = { ...desired, id: current.id };
        if (JSON.stringify(current) !== JSON.stringify(updated)) {
          next[existingIndex] = updated;
          changed(updated);
        }
        continue;
      }
      const placeholder = variant === 'stable' ? next.findIndex((s) => s.type === 'cmux' && !usableCmux(s)) : -1;
      if (placeholder >= 0) {
        next[placeholder] = { ...desired, id: next[placeholder].id };
        changed(next[placeholder]);
      } else {
        add(desired);
      }
      continue;
    }

    if (coveredClassic.has(variant)) {
      // An independent relay kept working when discovery mistook its classic
      // bundle for v2. Retire only the auto-created duplicate of that binary.
      const duplicate = classicBinary && next.find((s) => s.managed && s.type === 'cmux-tui' &&
        s.cmux_version === 2 && s.variant === variant && s.binary === classicBinary);
      if (duplicate) next.splice(next.indexOf(duplicate), 1);
      continue;
    }
    if (!binary) continue;
    let source;
    try {
      source = await provisionManagedCmux({ stateDirectory: stateDirectoryFor(managed.stateDirectory, variant), binary, variant, exclude: ports, run: managed.run });
    } catch { continue; }
    ports.add(Number(/:(\d+)\//.exec(source.url)[1]));
    const downgradedIndex = next.findIndex((s) => s.managed && s.type === 'cmux-tui' && s.cmux_version === 2 && s.variant === variant);
    const placeholder = variant === 'stable' ? next.findIndex((s) => s.type === 'cmux' && !usableCmux(s)) : -1;
    if (downgradedIndex >= 0) {
      next[downgradedIndex] = { ...source, ...identity, id: next[downgradedIndex].id };
      changed(next[downgradedIndex]);
    } else if (placeholder >= 0) {
      next[placeholder] = { ...source, ...identity, id: next[placeholder].id };
      changed(next[placeholder]);
    } else {
      add({ ...source, ...identity });
    }
    coveredClassic.add(variant);
  }
}

/** Adds available sources and reconciles managed sources with the installed cmux apps. */
export async function discoverSources(sources = [], { home = homedir(), lanHost = lanAddress(), fetch: request = fetch, tmux = tmuxInstalled, managed, cmuxTui = findCmuxTui, platform = process.platform } = {}) {
  const next = [...sources], added = [];
  const freeId = (base) => { let id = base; for (let n = 2; next.some((s) => s.id === id); n++) id = `${base}-${n}`; return id; };
  const add = (source) => { const entry = { ...source, id: freeId(source.id) }; next.push(entry); added.push(entry); };
  const changed = (source) => { if (!added.includes(source)) added.push(source); };
  if (!next.some((s) => s.type === 'tmux') && tmux()) add({ id: 'tmux', name: 'tmux', type: 'tmux' });
  if (!next.some((s) => s.type === 'codex' && (s.mode !== 'attach' || s.fallback_managed === true)) && await exists(join(home, '.codex'))) add({ id: 'codex', name: 'Codex', type: 'codex', mode: 'managed' });
  if (!next.some((s) => s.type === 'cmux-tui')) {
    // cmux DR2 for Windows ships the cmux TUI; the gateway keeps its main session running there.
    const binary = await cmuxTui();
    if (binary) add({ id: 'cmux-tui', name: platform === 'win32' ? 'cmux DR2' : 'cmux TUI', type: 'cmux-tui', binary, session: 'main', owner: platform === 'win32' });
  }
  try {
    const { enabled, access: _access, ...desktop } = JSON.parse(await readFile(join(home, '.cmuxremote', 'desktop', 'source.json'), 'utf8'));
    if (desktop.type === 'codex' && typeof desktop.id === 'string' && !next.some((s) => s.id === desktop.id)) add(desktop);
  } catch {}
  if (!next.some(usableCmux)) {
    const cmux = await cmuxSource({ home, lanHost, fetch: request });
    if (cmux) {
      const placeholder = next.findIndex((s) => s.type === 'cmux');
      if (placeholder >= 0) { next[placeholder] = { ...cmux, id: next[placeholder].id }; added.push(next[placeholder]); }
      else add({ id: 'cmux', ...cmux });
    }
  }
  await manageCmuxApps({ home, managed, next, add, changed });
  return { sources: next, added };
}

/** Adds discovered sources to the config file and returns their IDs. */
export async function discoverInto(path, options = {}) {
  const before = JSON.parse(await readFile(path, 'utf8'));
  const managed = { stateDirectory: join(dirname(path), STATE_DIRECTORY_NAME), ...options.managed };
  const { sources, added } = await discoverSources(before.sources ?? [], { ...options, managed });
  const retained = new Set(sources.map((s) => s.id));
  const retired = new Set((before.sources ?? []).filter((s) => !retained.has(s.id)).map((s) => JSON.stringify(s)));
  if (!added.length && !retired.size) return [];
  // Discovery may wait on the network, so merge into the latest file instead of the snapshot.
  const config = JSON.parse(await readFile(path, 'utf8'));
  const ids = new Set(added.map((s) => s.id));
  // A manual edit during discovery also protects a former duplicate from removal.
  config.sources = [...(config.sources ?? []).filter((s) => !ids.has(s.id) && !retired.has(JSON.stringify(s))), ...added];
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  await rename(temporary, path);
  return [...ids];
}
