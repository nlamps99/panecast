import { computePhoneGrid, PHONE_VIEWPORT_CLIENT_ID, PhoneViewportController } from '../phoneViewport';
import type { RpcChannel } from '../terminalSession';

describe('phoneViewport', () => {
  it('computes bounded columns and rows from viewport size and font metrics', () => {
    const grid = computePhoneGrid({ width: 390, height: 520, fontSize: 13, lineHeightMultiplier: 1.35 });
    expect(grid).not.toBeNull();
    expect(grid!.columns).toBeGreaterThanOrEqual(35);
    expect(grid!.columns).toBeLessThanOrEqual(60);
    expect(grid!.rows).toBeGreaterThanOrEqual(20);
    expect(grid!.rows).toBeLessThanOrEqual(40);
    expect(computePhoneGrid({ width: 50, height: 40, fontSize: 13 })).toBeNull();
  });

  it('claims terminal.viewport and automatically clears when switching terminals or disabling', async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const channel = {
      isOpen: true,
      call: jest.fn(async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        return { ok: true };
      }),
    } as unknown as RpcChannel;

    let clock = 1000;
    const controller = new PhoneViewportController(() => ++clock);

    await controller.sync({
      enabled: true,
      channel,
      target: { workspaceId: 'ws_1', surfaceId: 'term_1' },
      grid: { columns: 46, rows: 28 },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: 'terminal.viewport',
      params: {
        workspace_id: 'ws_1',
        surface_id: 'term_1',
        client_id: PHONE_VIEWPORT_CLIENT_ID,
        viewport_columns: 46,
        viewport_rows: 28,
        viewport_generation: 1001,
      },
    });

    // Duplicate sync with identical target and grid sends nothing.
    await controller.sync({
      enabled: true,
      channel,
      target: { workspaceId: 'ws_1', surfaceId: 'term_1' },
      grid: { columns: 46, rows: 28 },
    });
    expect(calls).toHaveLength(1);

    // Switching to term_2 clears term_1 first, then claims term_2 with monotonic generation.
    await controller.sync({
      enabled: true,
      channel,
      target: { workspaceId: 'ws_1', surfaceId: 'term_2' },
      grid: { columns: 46, rows: 28 },
    });
    expect(calls).toHaveLength(3);
    expect(calls[1].params).toMatchObject({ surface_id: 'term_1', clear: true, viewport_generation: 1002 });
    expect(calls[2].params).toMatchObject({ surface_id: 'term_2', viewport_columns: 46, viewport_rows: 28, viewport_generation: 1003 });

    // Releasing clears term_2.
    await controller.release();
    expect(calls).toHaveLength(4);
    expect(calls[3].params).toMatchObject({ surface_id: 'term_2', clear: true, viewport_generation: 1004 });
  });

  it('reports unsupported older gateways gracefully without throwing', async () => {
    const channel = {
      isOpen: true,
      call: jest.fn(async () => {
        const err = Object.assign(new Error('不支持 terminal.viewport'), { code: 'method_not_found' });
        throw err;
      }),
    } as unknown as RpcChannel;
    const controller = new PhoneViewportController();
    const res = await controller.sync({
      enabled: true,
      channel,
      target: { workspaceId: 'ws_1', surfaceId: 'term_1' },
      grid: { columns: 44, rows: 24 },
    });
    expect(res).toEqual({ unsupported: true });
    expect(controller.claimedGrid).toBeNull();
  });
});
