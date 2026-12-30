import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import QRCode from 'qrcode';
import type {
  BridgeInfo,
  WhatsAppState,
  WhatsAppStatus,
} from '../shared/whatsapp-types.js';

// Asks the local WhatsApp bridge whether it is connected, and for the pairing
// QR code while it is not. The bridge listens on localhost only, so the code
// never leaves this machine except to the signed-in OpenDots owner.

export interface WhatsAppStatusConfig {
  bridgeUrl: string;
  storeDir?: string;
  chats: string[];
  drafting: boolean;
}

export const whatsappStatusConfigFromEnv = (
  env: NodeJS.ProcessEnv,
  storeDir?: string,
  // From the Messenger settings: whether drafting is on, and for which chats.
  drafting: { enabled: boolean; chats: string[] } = {
    enabled: false,
    chats: [],
  },
): WhatsAppStatusConfig => ({
  bridgeUrl: (env.WHATSAPP_BRIDGE_URL || 'http://127.0.0.1:8080').replace(
    /\/+$/,
    '',
  ),
  storeDir: storeDir ?? (env.WHATSAPP_STORE_DIR || undefined),
  chats: drafting.chats,
  drafting: drafting.enabled,
});

const STATES: Record<string, WhatsAppState> = {
  connected: 'live',
  waiting_for_scan: 'waiting_for_scan',
  disconnected: 'disconnected',
  logged_out: 'logged_out',
  starting: 'disconnected',
};

const HINTS: Partial<Record<WhatsAppState, string>> = {
  waiting_for_scan:
    'On your phone open WhatsApp, then Settings, Linked devices, Link a device, and scan this code.',
  disconnected:
    'The bridge is running but not connected to WhatsApp. It reconnects by itself; if this stays, restart the bridge.',
  logged_out:
    'This device was unlinked from your phone. Stop the bridge, delete its store/whatsapp.db and start it again to get a new QR code.',
  bridge_offline:
    'The WhatsApp bridge is not running. Press Start and this page updates by itself.',
};

const lastMessageAt = (storeDir?: string) => {
  if (!storeDir) return undefined;
  try {
    const db = new DatabaseSync(join(storeDir, 'messages.db'), {
      readOnly: true,
    });
    try {
      const row = db.prepare('SELECT MAX(timestamp) AS t FROM messages').get();
      return row?.t
        ? new Date(String(row.t).replace(' ', 'T')).toISOString()
        : undefined;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
};

export async function whatsappStatus(
  config: WhatsAppStatusConfig,
  fetcher: typeof fetch = fetch,
  bridge: BridgeInfo = { phase: 'stopped', log: [] },
): Promise<WhatsAppStatus> {
  const base = {
    bridge,
    drafting: { enabled: config.drafting, chats: config.chats },
    lastMessageAt: lastMessageAt(config.storeDir),
  };
  let body: { status?: unknown; qr?: unknown; changedAt?: unknown };
  try {
    const response = await fetcher(`${config.bridgeUrl}/api/status`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) throw new Error(String(response.status));
    body = (await response.json()) as typeof body;
  } catch {
    return {
      ...base,
      external: false,
      state: 'bridge_offline',
      hint:
        bridge.phase === 'building'
          ? 'Building the bridge. The first time this takes a minute or two.'
          : bridge.phase === 'running'
            ? 'The bridge is starting. This page updates by itself.'
            : HINTS.bridge_offline,
    };
  }
  const state = STATES[String(body.status)] ?? 'disconnected';
  const qr = typeof body.qr === 'string' ? body.qr : '';
  return {
    ...base,
    external: bridge.phase !== 'running' && bridge.phase !== 'stopping',
    state,
    changedAt: typeof body.changedAt === 'string' ? body.changedAt : undefined,
    ...(state === 'waiting_for_scan' && qr
      ? {
          qrSvg: await QRCode.toString(qr, {
            type: 'svg',
            margin: 2,
            errorCorrectionLevel: 'L',
          }),
        }
      : {}),
    hint: HINTS[state],
  };
}
