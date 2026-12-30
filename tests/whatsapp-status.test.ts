import { describe, expect, it } from 'vitest';
import {
  whatsappStatus,
  whatsappStatusConfigFromEnv,
} from '../src/server/whatsapp-status.js';

const config = whatsappStatusConfigFromEnv({}, undefined, {
  enabled: false,
  chats: ['Asha', 'Ravi'],
});
const bridge = (body: unknown, ok = true) =>
  (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

describe('WhatsApp status', () => {
  it('defaults to the local bridge and carries the chosen chats', () => {
    expect(config.bridgeUrl).toBe('http://127.0.0.1:8080');
    expect(config.chats).toEqual(['Asha', 'Ravi']);
    expect(config.drafting).toBe(false);
  });

  it('is live when the bridge is connected', async () => {
    const status = await whatsappStatus(
      config,
      bridge({ status: 'connected', changedAt: '2026-12-22T10:00:00Z' }),
    );
    expect(status.state).toBe('live');
    expect(status.qrSvg).toBeUndefined();
  });

  it('turns the pairing code into an SVG while waiting for a scan', async () => {
    const status = await whatsappStatus(
      config,
      bridge({ status: 'waiting_for_scan', qr: '2@abc,def,ghi' }),
    );
    expect(status.state).toBe('waiting_for_scan');
    expect(status.qrSvg).toMatch(/^<svg/);
    expect(status.hint).toContain('Link a device');
  });

  it('reports a stopped bridge instead of failing', async () => {
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    expect((await whatsappStatus(config, down)).state).toBe('bridge_offline');
    expect((await whatsappStatus(config, bridge({}, false))).state).toBe(
      'bridge_offline',
    );
  });

  it('shows logged out when the phone unlinked the device', async () => {
    const status = await whatsappStatus(
      config,
      bridge({ status: 'logged_out' }),
    );
    expect(status.state).toBe('logged_out');
  });
});
