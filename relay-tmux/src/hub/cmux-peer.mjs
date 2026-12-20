import { setTimeout as delay } from 'node:timers/promises';
import { RpcPeer, localEndpoint } from './rpc.mjs';

const LISTS = new Set(['window.list', 'workspace.list', 'surface.list']);

// The shipped Swift relay wraps cmux's RPCError in an internal_error string.
// Also accept the original structured error when forwarded directly.
export function cmuxPollDelay(error) {
  const wrapped = error?.code === 'internal_error' && /RPCError\(code: "rate_limited"/.test(error.message);
  if (!wrapped && error?.code !== 'rate_limited') return null;
  const ms = error.data?.retry_after_ms ?? error.message?.match(/"retry_after_ms": (?:SharedKit\.)?JSONValue\.int\((\d+)\)/)?.[1];
  return Math.max(10, Number(ms) || 100);
}

/** A phone refresh asks for sources, windows and workspaces together. Classic
 * cmux shares one polling budget across those reads and the live screen. */
export class CmuxRelayPeer extends RpcPeer {
  constructor(config) {
    super({ url: localEndpoint(config.url), token: config.token, protocols: ['cmuxremote.v1'],
      hello: { protocolVersion: 1, appVersion: 'panecast-hub/0.1', deviceId: config.device_id } });
    this.lists = new Map();
    this.tail = Promise.resolve();
  }

  call(method, params = {}) {
    // No writes (including input) ever wait for a listing or get retried.
    if (!LISTS.has(method)) return super.call(method, params);
    const key = JSON.stringify([method, params]);
    if (this.lists.has(key)) return this.lists.get(key);
    const read = this.tail.then(() => this.list(method, params)).finally(() => this.lists.delete(key));
    this.lists.set(key, read);
    this.tail = read.catch(() => {});
    return read;
  }

  async list(method, params) {
    const deadline = Date.now() + 1200;
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await super.call(method, params);
        if (method === 'window.list') this.lastWindows = { result, at: Date.now() };
        return result;
      } catch (error) {
        const wait = cmuxPollDelay(error);
        if (wait === null) throw error;
        if (attempt >= 8 || Date.now() + wait > deadline) {
          // Dropping a window also drops the phone's selection and cached tabs.
          if (method === 'window.list' && this.lastWindows && Date.now() - this.lastWindows.at < 30_000) return this.lastWindows.result;
          throw error;
        }
        await delay(wait);
      }
    }
  }
}
