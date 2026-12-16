import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// One Claude Code session per OpenDots conversation (thread). A Dot can hold
// many conversations at once (page chats, Slack threads, scheduled tasks),
// so the session is keyed by thread, never by Dot, to keep their context
// separate. Intelligence remains the record the UI reads; the session is
// only the model's working memory for that thread.
export class ClaudeSessionStore {
  private db: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS claude_code_sessions (
        threadId TEXT PRIMARY KEY,
        dotId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        updatedAt INTEGER NOT NULL
      );`);
  }

  // A session belongs to the Dot that started it. If the thread is now bound
  // to another Dot, its old context must not carry over.
  get(threadId: string, dotId: string): string | undefined {
    const row = this.db
      .prepare(
        'SELECT sessionId, dotId FROM claude_code_sessions WHERE threadId = ?',
      )
      .get(threadId) as { sessionId: string; dotId: string } | undefined;
    return row && row.dotId === dotId ? row.sessionId : undefined;
  }

  set(threadId: string, dotId: string, sessionId: string) {
    this.db
      .prepare(
        `INSERT INTO claude_code_sessions (threadId, dotId, sessionId, updatedAt)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(threadId) DO UPDATE SET dotId = excluded.dotId,
           sessionId = excluded.sessionId, updatedAt = excluded.updatedAt`,
      )
      .run(threadId, dotId, sessionId, Date.now());
  }

  delete(threadId: string) {
    this.db
      .prepare('DELETE FROM claude_code_sessions WHERE threadId = ?')
      .run(threadId);
  }

  close() {
    this.db.close();
  }
}

const stores = new Map<string, ClaudeSessionStore>();
// One store per database file, shared by Dot turns and conversation deletes.
export function claudeSessions(path: string) {
  let store = stores.get(path);
  if (!store) {
    store = new ClaudeSessionStore(path);
    stores.set(path, store);
  }
  return store;
}

// Claude Code files a session's transcript under its config directory, in a
// folder named after the working directory.
export function claudeTranscriptPath(
  workdir: string,
  sessionId: string,
  env: Record<string, string | undefined> = process.env,
) {
  return join(
    env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    'projects',
    workdir.replace(/[^a-zA-Z0-9]/g, '-'),
    `${sessionId}.jsonl`,
  );
}
