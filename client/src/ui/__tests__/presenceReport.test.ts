const state: { machine: unknown; watches: unknown[] } = { machine: null, watches: [] };
jest.mock('../../state/appStore', () => ({ appStore: { getState: () => ({ machine: state.machine }), watchedInboxes: () => state.watches } }));
// eslint-disable-next-line import/first
import { personIsHere, presenceChannels } from '../usePresenceReport';

const channel = (name: string) => ({ name, isOpen: true, call: jest.fn(), onPush: jest.fn(), onStatus: jest.fn() });

describe('presence report', () => {
  it('counts keyboard or mouse use in the last two minutes, anywhere on the computer', async () => {
    expect(await personIsHere(async () => 30, () => false)).toBe(true);
    expect(await personIsHere(async () => 600, () => true)).toBe(false);
  });

  it('falls back to a focused window where the idle time is unknown', async () => {
    expect(await personIsHere(undefined, () => true)).toBe(true);
    expect(await personIsHere(async () => null, () => false)).toBe(false);
    expect(await personIsHere(async () => { throw new Error('old app'); }, () => true)).toBe(true);
  });

  it('goes to the computer on screen and the watched ones, never to a shared window or the demo', () => {
    const mine = channel('mine'), other = channel('other'), shared = channel('shared');
    state.machine = { mode: 'relay', computer: { id: 'a' }, channel: mine };
    state.watches = [{ computer: { id: 'b' }, channel: other }, { computer: { id: 'c', share: { name: '分享' } }, channel: shared }];
    expect(presenceChannels()).toEqual([mine, other]);
    state.machine = { mode: 'relay', computer: { id: 'd', share: { name: '分享' } }, channel: shared };
    expect(presenceChannels()).toEqual([other]);
    state.machine = { mode: 'demo', computer: null, channel: mine };
    state.watches = [];
    expect(presenceChannels()).toEqual([]);
  });
});
