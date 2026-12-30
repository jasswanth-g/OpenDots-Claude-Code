import { useEffect, useState, type KeyboardEvent } from 'react';
import { PlugZap, RefreshCw, Trash2 } from 'lucide-react';
import type { ClaudeCatalogEntry } from '../shared/claude-catalog-types';
import type { Connection } from '../shared/connection-types';
import { api } from './api';
// Lives inside the Dot form, so it saves immediately through its own
// requests and keeps Enter from submitting the surrounding form.
const stayInSection = (event: KeyboardEvent) => {
  if (event.key === 'Enter') event.preventDefault();
};
export function ConnectionsSection({ dotId }: { dotId: string }) {
  const [connections, setConnections] = useState<Connection[]>();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  // Local MCP servers already set up in Claude Code on the server's machine.
  const [claudeServers, setClaudeServers] = useState<
    { name: string; program: string }[]
  >([]);
  const [claudeServer, setClaudeServer] = useState('');
  // Everything Claude Code can see: yours, plugins' and account connectors.
  const [catalog, setCatalog] = useState<ClaudeCatalogEntry[]>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api<Connection[]>(`/dots/${encodeURIComponent(dotId)}/connections`)
      .then((value) => active && setConnections(value))
      .catch(
        (cause) =>
          active &&
          setError(
            cause instanceof Error
              ? cause.message
              : 'Could not load connections.',
          ),
      );
    // Optional: the list is empty when Claude Code is not on the server.
    void api<{ name: string; program: string }[]>('/claude-code-servers')
      .then((value) => active && setClaudeServers(value))
      .catch(() => {});
    void api<ClaudeCatalogEntry[]>('/claude-code-catalog')
      .then((value) => active && setCatalog(value))
      .catch(() => active && setCatalog([]));
    return () => {
      active = false;
    };
  }, [dotId]);
  const run = async <T,>(key: string, request: () => Promise<T>) => {
    setBusy(key);
    setError('');
    try {
      return await request();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Request failed.');
    } finally {
      setBusy('');
    }
  };
  const replace = (next: Connection) =>
    setConnections((list) =>
      list?.map((item) => (item.id === next.id ? next : item)),
    );
  const add = async () => {
    const created = await run('add', () =>
      api<Connection>(
        `/dots/${encodeURIComponent(dotId)}/connections`,
        'POST',
        {
          name: name.trim(),
          url: url.trim(),
          ...(token.trim() ? { token: token.trim() } : {}),
        },
      ),
    );
    if (!created) return;
    setConnections((list) => [...(list ?? []), created]);
    setName('');
    setUrl('');
    setToken('');
  };
  const importable = claudeServers.filter(
    (server) =>
      !connections?.some(
        (item) => item.url === `claude-code:${encodeURIComponent(server.name)}`,
      ),
  );
  const hasEntry = (entry: ClaudeCatalogEntry) =>
    connections?.some((item) =>
      entry.kind === 'local'
        ? item.url === `claude-code:${encodeURIComponent(entry.name)}`
        : item.url === entry.url,
    );
  const useEntry = async (entry: ClaudeCatalogEntry) => {
    const created = await run(`catalog:${entry.name}`, () =>
      api<Connection>(
        `/dots/${encodeURIComponent(dotId)}/connections`,
        'POST',
        entry.kind === 'local'
          ? { name: entry.name.slice(0, 40), claudeServer: entry.name }
          : { name: entry.name.slice(0, 40), url: entry.url },
      ),
    );
    if (created) setConnections((list) => [...(list ?? []), created]);
  };
  const importServer = async () => {
    const created = await run('import', () =>
      api<Connection>(
        `/dots/${encodeURIComponent(dotId)}/connections`,
        'POST',
        { name: claudeServer.slice(0, 40), claudeServer },
      ),
    );
    if (!created) return;
    setConnections((list) => [...(list ?? []), created]);
    setClaudeServer('');
  };
  return (
    <fieldset className="space-access-fields connections-fields">
      <legend>Connections</legend>
      <p className="muted">
        Give this Dot tools from MCP servers. Read-only tools run on their own;
        anything else asks you in chat before it runs. Tokens stay on the
        server.
      </p>
      {connections?.map((connection) => (
        <div className="connection" key={connection.id}>
          <div className="connection-head">
            <PlugZap size={15} />
            <span>
              <strong>{connection.name}</strong>
              <small>
                {connection.url.startsWith('claude-code:')
                  ? 'From Claude Code · runs on this machine'
                  : new URL(connection.url).host}
                {connection.hasToken ? ' · token saved' : ''}
              </small>
            </span>
            <button
              type="button"
              className="icon-button"
              aria-label={`Refresh ${connection.name} tools`}
              disabled={!!busy}
              onClick={async () => {
                const next = await run(connection.id, () =>
                  api<Connection>(
                    `/connections/${connection.id}/refresh`,
                    'POST',
                    {},
                  ),
                );
                if (next) replace(next);
              }}
            >
              <RefreshCw size={15} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={`Remove ${connection.name}`}
              disabled={!!busy}
              onClick={async () => {
                if (!window.confirm(`Remove ${connection.name} from this Dot?`))
                  return;
                const done = await run(connection.id, () =>
                  api(`/connections/${connection.id}`, 'DELETE'),
                );
                if (done)
                  setConnections((list) =>
                    list?.filter((item) => item.id !== connection.id),
                  );
              }}
            >
              <Trash2 size={15} />
            </button>
          </div>
          {connection.error && (
            <p className="chat-error" role="alert">
              {connection.error}
            </p>
          )}
          {!connection.tools.length && (
            <p className="muted">This server offers no tools.</p>
          )}
          <ul className="connection-tools">
            {connection.tools.map((tool) => {
              const patch = async (value: {
                enabled?: boolean;
                requiresApproval?: boolean;
              }) => {
                const next = await run(connection.id, () =>
                  api<Connection>(
                    `/connections/${connection.id}/tools/${encodeURIComponent(tool.name)}`,
                    'PATCH',
                    value,
                  ),
                );
                if (next) replace(next);
              };
              return (
                <li key={tool.name}>
                  <label className="permission-row">
                    <input
                      type="checkbox"
                      checked={tool.enabled}
                      disabled={!!busy}
                      onChange={(event) =>
                        void patch({ enabled: event.target.checked })
                      }
                    />
                    <span>
                      <strong>
                        {tool.title}
                        {tool.readOnly && <em>read-only</em>}
                      </strong>
                      {tool.description && <small>{tool.description}</small>}
                    </span>
                  </label>
                  <label className="connection-approval">
                    <input
                      type="checkbox"
                      checked={tool.requiresApproval}
                      disabled={!!busy || !tool.enabled}
                      onChange={(event) =>
                        void patch({ requiresApproval: event.target.checked })
                      }
                    />
                    Ask first
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {catalog && catalog.length > 0 && (
        <div className="connection-add">
          <span className="field-label">Available in Claude Code</span>
          <p className="muted">
            Everything Claude Code can use: servers you set up, ones from
            plugins and your Claude account’s connectors. Connectors from your
            Claude account sign in through Claude, so OpenDots may be refused
            when it tries them; add a token above if the service gives you one.
          </p>
          <ul className="catalog-list">
            {catalog.map((entry) => (
              <li key={entry.name}>
                <span>
                  <strong>{entry.name}</strong>
                  <small>
                    {entry.kind === 'local'
                      ? `Runs on this machine · ${entry.program}`
                      : entry.kind === 'account'
                        ? 'Claude account connector'
                        : (entry.url && new URL(entry.url).host) || 'Remote'}
                    {entry.health === 'needs_auth' ? ' · needs sign-in' : ''}
                    {entry.health === 'failed' ? ' · not responding' : ''}
                  </small>
                </span>
                {hasEntry(entry) ? (
                  <em>Added</em>
                ) : (
                  <button
                    type="button"
                    className="connection-connect"
                    disabled={!!busy}
                    onClick={() => void useEntry(entry)}
                  >
                    {busy === `catalog:${entry.name}` ? 'Adding…' : 'Add'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!catalog?.length && importable.length > 0 && (
        <div className="connection-add">
          <label className="field-label" htmlFor="claude-server">
            Import from Claude Code
          </label>
          <select
            id="claude-server"
            value={claudeServer}
            aria-describedby="claude-server-help"
            onChange={(event) => setClaudeServer(event.target.value)}
          >
            <option value="">Choose a server</option>
            {importable.map((server) => (
              <option key={server.name} value={server.name}>
                {server.name} ({server.program})
              </option>
            ))}
          </select>
          <p className="muted" id="claude-server-help">
            Reuses a local MCP server you already set up in Claude Code. It runs
            on the OpenDots machine, with the access it has there.
          </p>
          <button
            type="button"
            className="connection-connect"
            disabled={!!busy || !claudeServer}
            onClick={() => void importServer()}
          >
            {busy === 'import' ? 'Importing…' : 'Import'}
          </button>
        </div>
      )}
      <div className="connection-add">
        <label className="field-label" htmlFor="connection-name">
          Add an MCP server
        </label>
        <input
          id="connection-name"
          placeholder="Name, e.g. GitHub"
          maxLength={40}
          value={name}
          onKeyDown={stayInSection}
          onChange={(event) => setName(event.target.value)}
        />
        <input
          aria-label="MCP server URL"
          placeholder="https://example.com/mcp"
          type="url"
          value={url}
          onKeyDown={stayInSection}
          onChange={(event) => setUrl(event.target.value)}
        />
        <input
          aria-label="Bearer token (optional)"
          placeholder="Bearer token (optional)"
          type="password"
          autoComplete="off"
          value={token}
          onKeyDown={stayInSection}
          onChange={(event) => setToken(event.target.value)}
        />
        <button
          type="button"
          className="connection-connect"
          disabled={!!busy || !name.trim() || !url.trim()}
          onClick={() => void add()}
        >
          {busy === 'add' ? 'Connecting…' : 'Connect'}
        </button>
      </div>
      {error && (
        <p className="chat-error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
