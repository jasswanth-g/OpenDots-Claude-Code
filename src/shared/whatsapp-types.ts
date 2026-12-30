// What the WhatsApp screen shows. `state` is the one word the screen leads
// with: live, waiting_for_scan, disconnected, logged_out, or bridge_offline.
export type WhatsAppState =
  | 'live'
  | 'waiting_for_scan'
  | 'disconnected'
  | 'logged_out'
  | 'bridge_offline';

export interface WhatsAppStatus {
  state: WhatsAppState;
  // The pairing QR code as an SVG image, only while waiting for a scan.
  qrSvg?: string;
  // When the bridge last changed state.
  changedAt?: string;
  // When the newest message reached messages.db.
  lastMessageAt?: string;
  // Drafting: whether the watcher is on and which chats it reads.
  drafting: { enabled: boolean; chats: string[] };
  // Plain words on what to do next, when something needs attention.
  hint?: string;
  // The bridge process this server started, if any.
  bridge: BridgeInfo;
  // A bridge answers but OpenDots did not start it, so it cannot stop it.
  external: boolean;
}

// The bridge program as OpenDots manages it. stopped: not started by
// OpenDots; building/running/stopping: its own process; failed: it ended.
export interface BridgeInfo {
  phase: 'stopped' | 'building' | 'running' | 'stopping' | 'failed';
  error?: string;
  // Last few plain output lines, to explain a failure.
  log: string[];
}
