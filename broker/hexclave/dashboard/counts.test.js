import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Run the same unbundled function injected into both dashboard chunks.
const source = readFileSync(new URL('./counts.js', import.meta.url), 'utf8');
function setup(readCounts) {
  const document = Object.assign(new EventTarget(), { hidden: false });
  const window = new EventTarget();
  const createHook = runInNewContext(source + '\naccountCountHook', { document, window });
  let state = null, effect;
  const hook = createHook({
    useState: () => [state, next => { state = next; }],
    useEffect: fn => { effect = fn; },
  }, readCounts);
  const app = {};
  const read = includeAnonymous => hook(app, includeAnonymous);
  const initial = read();
  return { document, window, read, hook, initial, dispose: effect() };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('DR2 dashboard account totals', () => {
  test('starts loading, excludes anonymous users by default and isolates app state', async () => {
    const page = setup(async () => ({ total_users: 9, anonymous_users: 2 }));
    assert.equal(page.initial, undefined);
    await settle();
    assert.equal(page.read(), 7);
    assert.equal(page.read(true), 9);
    assert.equal(page.hook(null), undefined);
    assert.equal(page.hook({}), undefined);
    page.dispose();
  });

  test('failures and invalid counts stay distinct from a real zero', async () => {
    let response;
    const page = setup(async () => {
      if (!response) throw new Error('request failed');
      return response;
    });
    await settle();
    assert.equal(page.read(), null);
    response = { total_users: 1, anonymous_users: 2 };
    page.window.dispatchEvent(new Event('pageshow'));
    await settle();
    assert.equal(page.read(), null);
    response = { total_users: 0, anonymous_users: 0 };
    page.document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    assert.equal(page.read(), 0);
    page.dispose();
  });

  test('avoids concurrent reads and ignores responses after navigation', async () => {
    let calls = 0, finish;
    const page = setup(() => new Promise(resolve => { calls++; finish = resolve; }));
    page.window.dispatchEvent(new Event('pageshow'));
    assert.equal(calls, 1);
    page.dispose();
    finish({ total_users: 3, anonymous_users: 0 });
    await settle();
    page.document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(calls, 1);
    assert.equal(page.read(), undefined);
  });
});
