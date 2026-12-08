import { SpeedLimiter } from '../store';

describe('sync speed limit', () => {
  it('gives each chunk the next free slot, shared by every pair', async () => {
    let now = 0;
    const slept: number[] = [];
    const limiter = new SpeedLimiter(() => 512 * 1024, () => now, async (ms) => { slept.push(ms); now += ms; });
    await limiter.take(512 * 1024);
    await limiter.take(512 * 1024);
    await limiter.take(256 * 1024);
    expect(slept).toEqual([1000, 1000]);
    // After a pause the limit does not save up a burst.
    now += 10_000;
    await limiter.take(512 * 1024);
    expect(slept).toEqual([1000, 1000]);
  });

  it('sizes chunks to about a second of the limit, and does nothing without one', async () => {
    let rate = 256 * 1024;
    const limiter = new SpeedLimiter(() => rate, () => 0, async () => { throw new Error('no wait expected'); });
    expect(limiter.chunkBytes(1024 * 1024)).toBe(Math.floor(256 * 1024 / 3) * 3);
    rate = 8 * 1024;
    expect(limiter.chunkBytes(1024 * 1024)).toBe(64 * 1024);
    rate = 0;
    expect(limiter.chunkBytes(1024 * 1024)).toBe(1024 * 1024);
    await limiter.take(10 * 1024 * 1024);
  });
});
