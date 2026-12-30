import { useEffect, useState } from 'react';
import { Play, RefreshCw, Square } from 'lucide-react';
import type { WhatsAppState, WhatsAppStatus } from '../shared/whatsapp-types';
import { api } from './api';

// Fast while a QR code is on screen (it rotates about every 20 seconds and
// the page should flip to Live the moment it is scanned), slow otherwise.
const POLL_SCANNING_MS = 2000;
const POLL_MS = 5000;

const LABEL: Record<WhatsAppState, string> = {
  live: 'Live',
  waiting_for_scan: 'Waiting for scan',
  disconnected: 'Disconnected',
  logged_out: 'Logged out',
  bridge_offline: 'Bridge not running',
};

const ago = (iso?: string) => {
  if (!iso) return 'never';
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};

// The Connection tab of the Messenger page: link the phone to the bridge and
// see whether it is receiving messages.
export function WhatsAppConnection() {
  const [status, setStatus] = useState<WhatsAppStatus>();
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const [acting, setActing] = useState(false);
  const state = status?.state;
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const next = await api<WhatsAppStatus>('/whatsapp');
        if (!active) return;
        setStatus(next);
        setError('');
        timer = setTimeout(
          () => void load(),
          next.state === 'waiting_for_scan' ||
            next.bridge.phase === 'building' ||
            next.state === 'bridge_offline'
            ? POLL_SCANNING_MS
            : POLL_MS,
        );
      } catch (cause) {
        if (!active) return;
        setError(
          cause instanceof Error ? cause.message : 'Could not reach OpenDots.',
        );
        timer = setTimeout(() => void load(), POLL_MS);
      }
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // `tick` restarts polling when the owner presses Refresh.
  }, [tick]);
  const control = async (action: 'start' | 'stop') => {
    setActing(true);
    setError('');
    try {
      setStatus(await api<WhatsAppStatus>(`/whatsapp/${action}`, 'POST', {}));
      setTick((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Request failed.');
    } finally {
      setActing(false);
    }
  };
  const phase = status?.bridge.phase;
  const canStart =
    !!status &&
    state === 'bridge_offline' &&
    phase !== 'building' &&
    phase !== 'running' &&
    phase !== 'stopping';
  const canStop = phase === 'running' || phase === 'building';
  return (
    <>
      <div className="whatsapp-actions">
        <button onClick={() => setTick(tick + 1)}>
          <RefreshCw size={15} />
          Refresh
        </button>
      </div>
      {error && (
        <p className="chat-error" role="alert">
          {error}
        </p>
      )}
      {!status && !error && <p className="muted">Checking the bridge…</p>}
      {status && state && (
        <section className="whatsapp-card" aria-live="polite">
          <div className={`whatsapp-state ${state}`}>
            <span className="whatsapp-pulse" aria-hidden="true" />
            <strong>{LABEL[state]}</strong>
          </div>
          {status.qrSvg && (
            <img
              className="whatsapp-qr"
              alt="WhatsApp pairing QR code"
              width={264}
              height={264}
              src={`data:image/svg+xml;utf8,${encodeURIComponent(status.qrSvg)}`}
            />
          )}
          {status.hint && <p className="muted">{status.hint}</p>}
          <div className="whatsapp-actions">
            {canStart && (
              <button
                className="primary"
                disabled={acting}
                onClick={() => void control('start')}
              >
                <Play size={15} />
                {phase === 'failed' ? 'Try again' : 'Start WhatsApp'}
              </button>
            )}
            {canStop && (
              <button disabled={acting} onClick={() => void control('stop')}>
                <Square size={14} />
                Stop
              </button>
            )}
          </div>
          {status.external && state !== 'bridge_offline' && (
            <p className="muted">
              The bridge was started outside OpenDots, so it can only be stopped
              where it was started.
            </p>
          )}
          {status.bridge.error && (
            <p className="chat-error" role="alert">
              {status.bridge.error}
            </p>
          )}
          {status.bridge.error && status.bridge.log.length > 0 && (
            <pre className="whatsapp-log">{status.bridge.log.join('\n')}</pre>
          )}
          <dl className="whatsapp-facts">
            <div>
              <dt>Last message stored</dt>
              <dd>{ago(status.lastMessageAt)}</dd>
            </div>
            {status.changedAt && state !== 'bridge_offline' && (
              <div>
                <dt>Connection changed</dt>
                <dd>{ago(status.changedAt)}</dd>
              </div>
            )}
            <div>
              <dt>Draft replies</dt>
              <dd>
                {status.drafting.enabled
                  ? status.drafting.chats.length
                    ? `On for ${status.drafting.chats.join(', ')}`
                    : 'On, no chats picked'
                  : 'Off (turn on in the Settings tab)'}
              </dd>
            </div>
          </dl>
        </section>
      )}
    </>
  );
}
