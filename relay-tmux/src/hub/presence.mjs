import { execFile } from 'node:child_process';

/**
 * Whether the person is at a computer right now, so the phone can stay quiet:
 * they are if a Panecast desktop app said so lately (`client.presence`, sent
 * while its computer has had keyboard or mouse input), or if this Mac itself
 * is unlocked and was used in the last two minutes.
 */
export class Presence {
  constructor({ local = macActivity, now = Date.now, activeMs = 120_000 } = {}) {
    this.local = local; this.now = now; this.activeMs = activeMs; this.reportedAt = -Infinity;
  }

  /** A desktop app's report: `{ active: true }` while its person is using that computer. */
  report(params) {
    if (params?.active === true) this.reportedAt = this.now();
  }

  async here() {
    if (this.now() - this.reportedAt < this.activeMs) return true;
    const local = await Promise.resolve().then(() => this.local()).catch(() => null);
    return Boolean(local && !local.locked && local.idleSeconds * 1000 < this.activeMs);
  }
}

const run = (file, args) => new Promise((resolve) => {
  execFile(file, args, { timeout: 2000, maxBuffer: 1 << 20 }, (error, stdout) => resolve(error ? '' : String(stdout)));
});

/** This Mac's seconds since the last keyboard or mouse input, and whether its screen is locked; null elsewhere. */
export async function macActivity() {
  if (process.platform !== 'darwin') return null;
  const [hid, root] = await Promise.all([
    run('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4', '-r', '-k', 'HIDIdleTime']),
    run('/usr/sbin/ioreg', ['-n', 'Root', '-d', '1']),
  ]);
  return parseActivity(hid, root);
}

export function parseActivity(hid, root) {
  const idle = /"HIDIdleTime" = (\d+)/.exec(hid);
  if (!idle) return null;
  return { idleSeconds: Number(idle[1]) / 1e9, locked: /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(root) };
}
