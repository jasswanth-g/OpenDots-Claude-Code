import { useEffect, useState } from 'react';
import type { Dot } from '../shared/types';
import type {
  MessengerSettings,
  MessengerSetup,
} from '../shared/messenger-types';
import { api } from './api';

const SHOWN = 60;

// The Settings tab of the Messenger page: which Dot drafts, and for whom.
// Saving applies at once; nothing here needs a restart or the .env file.
export function MessengerSettingsTab({ dots }: { dots: Dot[] }) {
  const [setup, setSetup] = useState<MessengerSetup>();
  const [draft, setDraft] = useState<MessengerSettings>();
  const [people, setPeople] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const take = (next: MessengerSetup) => {
    setSetup(next);
    setDraft(next.settings);
    setPeople(next.settings.teams.people.join(', '));
  };
  useEffect(() => {
    let active = true;
    void api<MessengerSetup>('/messenger/settings')
      .then((next) => active && take(next))
      .catch(
        (cause) =>
          active &&
          setError(
            cause instanceof Error ? cause.message : 'Could not load settings.',
          ),
      );
    return () => {
      active = false;
    };
  }, []);
  if (!setup || !draft)
    return error ? (
      <p className="chat-error" role="alert">
        {error}
      </p>
    ) : (
      <p className="muted">Loading settings…</p>
    );
  const change = (next: MessengerSettings) => {
    setDraft(next);
    setSaved(false);
  };
  const picked = draft.whatsapp.chats;
  const toggle = (jid: string, on: boolean) =>
    change({
      ...draft,
      whatsapp: {
        ...draft.whatsapp,
        chats: on ? [...picked, jid] : picked.filter((item) => item !== jid),
      },
    });
  // Picked chats first, the bridge's own chats after, newest first.
  const known = new Map(setup.chats.map((chat) => [chat.jid, chat]));
  const rows = [
    ...picked.map(
      (jid) =>
        known.get(jid) ?? { jid, name: jid, group: jid.endsWith('@g.us') },
    ),
    ...setup.chats.filter((chat) => !picked.includes(chat.jid)),
  ];
  const term = search.trim().toLowerCase();
  const matches = rows.filter(
    (chat) =>
      !term ||
      chat.name.toLowerCase().includes(term) ||
      chat.jid.toLowerCase().includes(term),
  );
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      take(
        await api<MessengerSetup>('/messenger/settings', 'PUT', {
          ...draft,
          teams: {
            ...draft.teams,
            people: people
              .split(',')
              .map((name) => name.trim())
              .filter(Boolean),
          },
        }),
      );
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Not saved.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="messenger-settings">
      <section>
        <label className="field-label" htmlFor="messenger-dot">
          Dot that writes the drafts
        </label>
        <select
          id="messenger-dot"
          value={draft.dotId}
          onChange={(event) => change({ ...draft, dotId: event.target.value })}
        >
          <option value="">Choose a Dot…</option>
          {dots.map((dot) => (
            <option key={dot.id} value={dot.id}>
              {dot.name}
            </option>
          ))}
        </select>
        <p className="muted">
          This Dot and its draft conversations are kept off the Dots and recent
          chats lists. Its instructions and connections are still under Dot
          settings and Connections.
        </p>
      </section>

      <section>
        <label className="permission-row">
          <input
            type="checkbox"
            checked={draft.whatsapp.enabled}
            onChange={(event) =>
              change({
                ...draft,
                whatsapp: { ...draft.whatsapp, enabled: event.target.checked },
              })
            }
          />
          <strong>Draft replies for WhatsApp</strong>
        </label>
        {setup.problems.whatsapp && (
          <p className="chat-error" role="alert">
            Not drafting yet: {setup.problems.whatsapp}
          </p>
        )}
        <p className="muted">
          Only the chats you tick are read. {picked.length} chosen.
        </p>
        {rows.length ? (
          <>
            <input
              type="search"
              aria-label="Search chats"
              placeholder="Search chats"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <ul className="messenger-chats">
              {matches.slice(0, SHOWN).map((chat) => (
                <li key={chat.jid}>
                  <label className="permission-row">
                    <input
                      type="checkbox"
                      checked={picked.includes(chat.jid)}
                      onChange={(event) =>
                        toggle(chat.jid, event.target.checked)
                      }
                    />
                    <span>{chat.name}</span>
                    {chat.group && <span className="muted">group</span>}
                  </label>
                </li>
              ))}
            </ul>
            {matches.length > SHOWN && (
              <p className="muted">
                Showing {SHOWN} of {matches.length}. Search to find the rest.
              </p>
            )}
            {!matches.length && <p className="muted">No chat matches.</p>}
          </>
        ) : (
          <p className="muted">
            No chats to pick yet. Start WhatsApp on the Connection tab and link
            your phone; chats appear here as messages arrive.
          </p>
        )}
        <label className="field-label" htmlFor="messenger-groups">
          In a group you ticked
        </label>
        <select
          id="messenger-groups"
          value={draft.whatsapp.groups}
          onChange={(event) =>
            change({
              ...draft,
              whatsapp: {
                ...draft.whatsapp,
                groups: event.target.value === 'off' ? 'off' : 'mentioned',
              },
            })
          }
        >
          <option value="mentioned">Draft only when I am mentioned</option>
          <option value="off">Never draft</option>
        </select>
      </section>

      <section>
        <label className="permission-row">
          <input
            type="checkbox"
            checked={draft.teams.enabled}
            onChange={(event) =>
              change({
                ...draft,
                teams: { ...draft.teams, enabled: event.target.checked },
              })
            }
          />
          <strong>Draft replies for Teams</strong>
        </label>
        {setup.problems.teams && (
          <p className="chat-error" role="alert">
            Not drafting yet: {setup.problems.teams}
          </p>
        )}
        <label className="field-label" htmlFor="messenger-people">
          Only these people
        </label>
        <input
          id="messenger-people"
          placeholder="Everyone (one-to-one chats)"
          value={people}
          onChange={(event) => {
            setPeople(event.target.value);
            setSaved(false);
          }}
        />
        <p className="muted">
          Names exactly as Teams shows them, separated by commas. Leave empty to
          draft for every one-to-one chat.
        </p>
      </section>

      {error && (
        <p className="chat-error" role="alert">
          {error}
        </p>
      )}
      <div className="draft-actions">
        <button className="primary" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        {saved && <span className="muted">Saved. It applies from now.</span>}
      </div>
    </div>
  );
}
