import { useEffect, useState } from 'react';
import { Check, Copy, MessageSquare, Send, X } from 'lucide-react';
import type {
  DraftStatus,
  MessengerDraft,
  MessengerInbox,
} from '../shared/messenger-types';
import { api } from './api';
import { WhatsAppConnection } from './WhatsAppScreen';
import { MessengerSettingsTab } from './MessengerSettings';
import type { Dot } from '../shared/types';

const POLL_MS = 4000;

const APP = { whatsapp: 'WhatsApp', teams: 'Teams' } as const;
const CLOSED: Record<Exclude<DraftStatus, 'waiting'>, string> = {
  sent: 'Sent',
  dismissed: 'Dismissed',
  replaced: 'Replaced by a newer draft',
  answered: 'You replied yourself',
  skipped: 'Skipped',
};

const time = (value: number | string) =>
  new Date(value).toLocaleString([], {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

function DraftCard({
  draft,
  onInbox,
  onOpenConversation,
}: {
  draft: MessengerDraft;
  onInbox: (inbox: MessengerInbox) => void;
  onOpenConversation: (threadId: string) => boolean;
}) {
  const [text, setText] = useState(draft.text);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const act = async (action: 'send' | 'sent' | 'dismiss') => {
    setBusy(true);
    setError('');
    try {
      onInbox(
        await api<MessengerInbox>(
          `/messenger/drafts/${draft.id}/${action}`,
          'POST',
          action === 'dismiss' ? {} : { text },
        ),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Request failed.');
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };
  const copyAndOpenTeams = async () => {
    setError('');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.location.assign('msteams:');
    } catch {
      setError('Could not copy. Select the text and copy it yourself.');
    }
  };
  const empty = !text.trim();
  return (
    <article className="draft-card">
      <header>
        <span className={`draft-app ${draft.app}`}>{APP[draft.app]}</span>
        <strong>{draft.chatName}</strong>
        <span className="muted">{time(draft.createdAt)}</span>
      </header>
      <ul className="draft-incoming">
        {draft.incoming.map((line, index) => (
          <li key={index}>
            <span className="muted">{line.from}</span>
            {line.text}
          </li>
        ))}
      </ul>
      <label className="field-label" htmlFor={`draft-${draft.id}`}>
        Your reply
      </label>
      <textarea
        id={`draft-${draft.id}`}
        rows={Math.min(10, Math.max(3, text.split('\n').length + 1))}
        value={text}
        disabled={busy}
        onChange={(event) => {
          setText(event.target.value);
          setConfirming(false);
          setCopied(false);
        }}
      />
      {error && (
        <p className="chat-error" role="alert">
          {error}
        </p>
      )}
      <div className="draft-actions">
        {draft.app === 'whatsapp' ? (
          confirming ? (
            <>
              <button
                className="primary"
                disabled={busy || empty}
                onClick={() => void act('send')}
              >
                <Send size={14} />
                {busy ? 'Sending…' : `Yes, send to ${draft.chatName}`}
              </button>
              <button disabled={busy} onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button
              className="primary"
              disabled={busy || empty}
              onClick={() => setConfirming(true)}
            >
              <Send size={14} />
              Send
            </button>
          )
        ) : (
          <>
            <button
              className="primary"
              disabled={busy || empty}
              onClick={() => void copyAndOpenTeams()}
            >
              <Copy size={14} />
              {copied ? 'Copied' : 'Copy and open Teams'}
            </button>
            <button disabled={busy} onClick={() => void act('sent')}>
              <Check size={14} />
              Mark as sent
            </button>
          </>
        )}
        {!confirming && (
          <>
            <button disabled={busy} onClick={() => void act('dismiss')}>
              <X size={14} />
              Dismiss
            </button>
            <button
              disabled={busy}
              onClick={() => {
                if (!onOpenConversation(draft.threadId))
                  setError('That conversation was deleted.');
              }}
            >
              <MessageSquare size={14} />
              Open conversation
            </button>
          </>
        )}
      </div>
    </article>
  );
}

// Messenger: the replies the Messenger Dot drafted, to edit and send, and the
// WhatsApp connection behind them.
export function MessengerScreen({
  dots,
  onInbox,
  onOpenConversation,
}: {
  dots: Dot[];
  onInbox: (inbox: MessengerInbox) => void;
  onOpenConversation: (threadId: string) => boolean;
}) {
  const [tab, setTab] = useState<'inbox' | 'settings' | 'connection'>('inbox');
  const [inbox, setInbox] = useState<MessengerInbox>();
  const [error, setError] = useState('');
  const update = (next: MessengerInbox) => {
    setInbox(next);
    onInbox(next);
  };
  useEffect(() => {
    if (tab !== 'inbox') return;
    let active = true;
    const load = () =>
      void api<MessengerInbox>('/messenger')
        .then((next) => {
          if (!active) return;
          update(next);
          setError('');
        })
        .catch((cause) => {
          if (active)
            setError(
              cause instanceof Error
                ? cause.message
                : 'Could not reach OpenDots.',
            );
        });
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
    // Reloads only when the tab changes; `update` just wraps two setters.
  }, [tab]);
  return (
    <main className="main-content">
      <div className="page-heading">
        <div>
          <span className="eyebrow">YOUR WORKSPACE</span>
          <h1>Messenger</h1>
          <p>
            Replies drafted for your chats. Nothing is sent until you press
            Send.
          </p>
        </div>
      </div>
      <div className="messenger-tabs" role="tablist">
        {(
          [
            ['inbox', 'Inbox'],
            ['settings', 'Settings'],
            ['connection', 'Connection'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? 'active' : ''}
            onClick={() => setTab(id)}
          >
            {label}
            {id === 'inbox' && !!inbox?.waiting.length && (
              <span className="messenger-count">{inbox.waiting.length}</span>
            )}
          </button>
        ))}
      </div>
      {tab === 'connection' ? (
        <WhatsAppConnection />
      ) : tab === 'settings' ? (
        <MessengerSettingsTab dots={dots} />
      ) : (
        <div className="messenger-inbox">
          {error && (
            <p className="chat-error" role="alert">
              {error}
            </p>
          )}
          {!inbox && !error && <p className="muted">Loading drafts…</p>}
          {inbox && !inbox.waiting.length && (
            <p className="muted">
              No drafts are waiting. A new one appears here when a chat you
              picked in Settings gets a message.
            </p>
          )}
          {inbox?.waiting.map((draft) => (
            <DraftCard
              key={draft.id}
              draft={draft}
              onInbox={update}
              onOpenConversation={onOpenConversation}
            />
          ))}
          {!!inbox?.recent.length && (
            <details className="messenger-recent">
              <summary>Earlier ({inbox.recent.length})</summary>
              <ul>
                {inbox.recent.map((draft) => (
                  <li key={draft.id}>
                    <div>
                      <strong>{draft.chatName}</strong>
                      <span className="muted">
                        {APP[draft.app]} ·{' '}
                        {draft.status === 'waiting' ? '' : CLOSED[draft.status]}{' '}
                        · {time(draft.closedAt ?? draft.createdAt)}
                      </span>
                    </div>
                    <p>{draft.text}</p>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </main>
  );
}
