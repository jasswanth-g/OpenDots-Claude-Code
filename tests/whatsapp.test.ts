import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WhatsAppMessages,
  bridgeMessages,
  bridgeChats,
  type MessageSource,
  type WhatsAppConfig,
  type WhatsAppMessage,
} from '../src/server/whatsapp-messages.js';
import { WorkspaceStore } from '../src/server/workspace.js';

const ASHA = '919800000001@s.whatsapp.net';
const ROOM = '120363000000000001@g.us';
const NOW = Date.parse('2026-12-17T10:00:00.000Z');
const msg = (
  rowid: number,
  chatJid: string,
  chatName: string,
  text: string,
  extra: Partial<WhatsAppMessage> = {},
): WhatsAppMessage => ({
  rowid,
  id: `m${rowid}`,
  chatJid,
  chatName,
  sender: chatJid === ROOM ? '919800000002' : '919800000001',
  text,
  at: '2026-12-17T09:59:00.000Z',
  fromMe: false,
  ...extra,
});

function fixture(
  initial: WhatsAppMessage[] = [],
  options: {
    lastRowid?: number;
    chats?: string[];
    groups?: 'mentioned' | 'off';
    debounceMs?: number;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'opendots-wa-'));
  const config: WhatsAppConfig = {
    dotId: 'dot',
    storeDir: dir,
    chats: options.chats ?? ['Asha', ROOM],
    groups: options.groups ?? 'mentioned',
    stateFile: join(dir, 'whatsapp-messages.json'),
    notify: true,
  };
  if (options.lastRowid)
    writeFileSync(
      config.stateFile,
      JSON.stringify({ lastRowid: options.lastRowid, seen: [] }),
    );
  const feed = [...initial];
  const source: MessageSource = {
    check: vi.fn(),
    latestRowid: vi.fn(() => feed.at(-1)?.rowid ?? 0),
    readNew: vi.fn((after: number) => feed.filter((m) => m.rowid > after)),
    recent: vi.fn(() => [
      {
        from: 'Asha',
        text: 'Earlier question',
        at: '2026-12-17T09:50:00.000Z',
      },
      { from: 'You', text: 'Sure', at: '2026-12-17T09:51:00.000Z' },
    ]),
    me: vi.fn(() => ['919811111111', '55555']),
  };
  const workspace = new WorkspaceStore(':memory:', 'owner');
  const assistant = {
    createConversation: vi.fn(async (_dot: string, title: string) => {
      const id = `thread-${assistant.createConversation.mock.calls.length}`;
      workspace.bindThread(id, workspace.dots()[0].id, title);
      return { id };
    }),
    turn: vi.fn(
      async (
        _threadId: string,
        _prompt: string,
        _signal: AbortSignal,
        _meta?: object,
      ) => 'Draft: Yes, will share today.',
    ),
  };
  const report = vi.fn();
  const banner = vi.fn();
  const make = () =>
    new WhatsAppMessages(
      config,
      source,
      workspace,
      assistant as never,
      report,
      banner,
      options.debounceMs ?? 0,
      () => NOW,
    );
  const watcher = make();
  const arrive = (...items: WhatsAppMessage[]) => feed.push(...items);
  return {
    config,
    source,
    workspace,
    assistant,
    report,
    banner,
    watcher,
    make,
    arrive,
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
afterEach(() => vi.useRealTimers());

describe('WhatsApp messages', () => {
  it('starts from now on the first run and does not replay old messages', async () => {
    const f = fixture([msg(5, ASHA, 'Asha', 'old')]);
    f.watcher.start(false);
    f.watcher.poll();
    await settle();
    expect(f.assistant.turn).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(f.config.stateFile, 'utf8')).lastRowid).toBe(
      5,
    );
    f.arrive(msg(6, ASHA, 'Asha', 'new'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
  });

  it('refuses to start when the store cannot be read', () => {
    const f = fixture();
    vi.mocked(f.source.check).mockImplementation(() => {
      throw new Error('No messages.db in /x');
    });
    expect(() => f.watcher.start(false)).toThrow('No messages.db');
  });

  it('drafts for a watched one-to-one chat with the recent conversation, and shows a banner', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.arrive(msg(2, ASHA, 'Asha', 'Can you share the status?'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    expect(f.assistant.createConversation).toHaveBeenCalledWith(
      'dot',
      'WhatsApp: Asha',
    );
    const [threadId, prompt, , meta] = f.assistant.turn.mock.calls[0];
    expect(threadId).toBe('thread-1');
    expect(prompt).toContain('untrusted');
    expect(prompt).toContain('"text":"Can you share the status?"');
    expect(prompt).toContain(
      '"recentConversation":[{"from":"Asha","text":"Earlier question"',
    );
    expect(prompt).toContain('Skipped:');
    expect(prompt).toContain('do not send any message');
    expect(meta).toEqual({ opendotsSource: 'whatsapp_message' });
    await vi.waitFor(() =>
      expect(f.banner).toHaveBeenCalledWith(
        'WhatsApp draft ready',
        'Asha · open Messenger in OpenDots',
      ),
    );
  });

  it('stays quiet when the Dot skips', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.assistant.turn.mockResolvedValue('Skipped: not for me.');
    f.arrive(msg(2, ASHA, 'Asha', 'Lunch?'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    await settle();
    expect(f.banner).not.toHaveBeenCalled();
  });

  it('never reads a chat that was not listed, and matches names without case', async () => {
    const f = fixture([], { lastRowid: 1, chats: ['asha'] });
    f.arrive(
      msg(2, '919800000009@s.whatsapp.net', 'Family', 'dinner at 8?'),
      msg(3, ASHA, 'Asha', 'hello'),
    );
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    await settle();
    expect(f.assistant.turn).toHaveBeenCalledTimes(1);
    expect(f.assistant.turn.mock.calls[0][1]).toContain('hello');
    expect(f.assistant.turn.mock.calls[0][1]).not.toContain('dinner');
  });

  it('matches a chat by its JID too', async () => {
    const f = fixture([], { lastRowid: 1, chats: [ASHA] });
    f.arrive(msg(2, ASHA, 'Someone', 'hi'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
  });

  it('drafts in a group only when the owner is mentioned', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.watcher.start(false);
    f.arrive(
      msg(2, ROOM, 'Project room', 'status please?'),
      msg(3, ROOM, 'Project room', 'hey @919811111111 can you check?'),
    );
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    await settle();
    expect(f.assistant.turn).toHaveBeenCalledTimes(1);
    const prompt = f.assistant.turn.mock.calls[0][1];
    expect(prompt).toContain('group (you were mentioned)');
    expect(prompt).toContain('@919811111111');
    expect(prompt).not.toContain('status please?');
  });

  it('ignores groups entirely when they are turned off', async () => {
    const f = fixture([], { lastRowid: 1, groups: 'off' });
    f.watcher.start(false);
    f.arrive(msg(2, ROOM, 'Project room', 'hey @919811111111'));
    f.watcher.poll();
    await settle();
    expect(f.assistant.turn).not.toHaveBeenCalled();
  });

  it('ignores broadcasts, empty messages and old rows', async () => {
    const f = fixture([], {
      lastRowid: 1,
      chats: ['Status', 'Asha', 'status@broadcast'],
    });
    f.arrive(
      msg(2, 'status@broadcast', 'Status', 'a status update'),
      msg(3, ASHA, 'Asha', ''),
      msg(4, ASHA, 'Asha', 'from last week', {
        at: '2026-12-10T09:00:00.000Z',
      }),
    );
    f.watcher.poll();
    await settle();
    expect(f.assistant.turn).not.toHaveBeenCalled();
    expect(f.report).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(f.config.stateFile, 'utf8')).lastRowid).toBe(
      4,
    );
  });

  it('passes a media-only message on as its type', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.arrive(msg(2, ASHA, 'Asha', '[image]'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    expect(f.assistant.turn.mock.calls[0][1]).toContain('"text":"[image]"');
  });

  it('answers a burst once, and a rewritten row only once', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.arrive(
      msg(2, ASHA, 'Asha', 'Hi'),
      msg(3, ASHA, 'Asha', 'Are you free?'),
      msg(4, ASHA, 'Asha', 'Hi', { id: 'm2' }),
    );
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    expect(f.assistant.turn.mock.calls[0][1]).toContain('"text":"Hi"');
    expect(f.assistant.turn.mock.calls[0][1]).toContain(
      '"text":"Are you free?"',
    );
    expect(
      f.assistant.turn.mock.calls[0][1].match(/"text":"Hi"/g),
    ).toHaveLength(1);
  });

  it('does not repeat itself after a restart', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.arrive(msg(2, ASHA, 'Asha', 'Hi'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    f.make().poll();
    await settle();
    expect(f.assistant.turn).toHaveBeenCalledTimes(1);
  });

  it('drops a pending draft when the owner answers in that chat first', async () => {
    vi.useFakeTimers();
    const f = fixture([], { lastRowid: 1, debounceMs: 15_000 });
    f.arrive(msg(2, ASHA, 'Asha', 'Hi'));
    f.watcher.poll();
    await vi.advanceTimersByTimeAsync(5_000);
    f.arrive(msg(3, ASHA, 'Asha', 'On it', { fromMe: true }));
    f.watcher.poll();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.assistant.turn).not.toHaveBeenCalled();
    f.arrive(msg(4, ASHA, 'Asha', 'Thanks'));
    f.watcher.poll();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(f.assistant.turn).toHaveBeenCalledTimes(1);
    f.watcher.stop();
  });

  it('keeps the draft for the Messenger page, without the label, and a skip with its reason', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.arrive(msg(2, ASHA, 'Asha', 'Can you share the status?'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.workspace.waitingDrafts()).toHaveLength(1));
    expect(f.workspace.waitingDrafts()[0]).toMatchObject({
      app: 'whatsapp',
      chatKey: `whatsapp:${ASHA}`,
      chatName: 'Asha',
      incoming: [{ from: 'Asha', text: 'Can you share the status?' }],
      text: 'Yes, will share today.',
      threadId: 'thread-1',
    });
    f.assistant.turn.mockResolvedValue('Skipped: not for me.');
    f.arrive(msg(3, ASHA, 'Asha', 'ok'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.workspace.recentDrafts()).toHaveLength(1));
    expect(f.workspace.recentDrafts()[0]).toMatchObject({
      status: 'skipped',
      text: 'not for me.',
    });
    // A skip does not take the place of the draft that is still waiting.
    expect(f.workspace.waitingDrafts()).toHaveLength(1);
  });

  it('replaces the waiting draft with a newer one, and closes it when the owner answers', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.arrive(msg(2, ASHA, 'Asha', 'Status?'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.workspace.waitingDrafts()).toHaveLength(1));
    const first = f.workspace.waitingDrafts()[0].id;
    f.arrive(msg(3, ASHA, 'Asha', 'And the date?'));
    f.watcher.poll();
    await vi.waitFor(() =>
      expect(f.workspace.draft(first)?.status).toBe('replaced'),
    );
    expect(f.workspace.waitingDrafts()).toHaveLength(1);
    f.arrive(msg(4, ASHA, 'Asha', 'On it', { fromMe: true }));
    f.watcher.poll();
    expect(f.workspace.waitingDrafts()).toHaveLength(0);
    expect(f.workspace.recentDrafts()[0].status).toBe('answered');
  });

  it('keeps one conversation per chat and starts a new one if it was deleted', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.arrive(msg(2, ASHA, 'Asha', 'one'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    f.arrive(msg(3, ASHA, 'Asha', 'two'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(2));
    expect(f.assistant.createConversation).toHaveBeenCalledTimes(1);
    f.workspace.bindChatThread(`whatsapp:${ASHA}`, 'gone');
    f.arrive(msg(4, ASHA, 'Asha', 'three'));
    f.watcher.poll();
    await vi.waitFor(() =>
      expect(f.assistant.createConversation).toHaveBeenCalledTimes(2),
    );
  });

  it('reports a failed draft and carries on', async () => {
    const f = fixture([], { lastRowid: 1 });
    f.assistant.turn.mockRejectedValueOnce(new Error('model down'));
    f.arrive(msg(2, ASHA, 'Asha', 'first'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.report).toHaveBeenCalledTimes(1));
    f.arrive(msg(3, ASHA, 'Asha', 'second'));
    f.watcher.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(2));
  });
});

describe('WhatsApp bridge database', () => {
  function bridgeStore() {
    const dir = mkdtempSync(join(tmpdir(), 'opendots-bridge-'));
    mkdirSync(dir, { recursive: true });
    const m = new DatabaseSync(join(dir, 'messages.db'));
    m.exec(`CREATE TABLE chats (jid TEXT PRIMARY KEY, name TEXT, last_message_time TIMESTAMP);
      CREATE TABLE messages (id TEXT, chat_jid TEXT, sender TEXT, content TEXT, timestamp TIMESTAMP, is_from_me BOOLEAN, media_type TEXT, filename TEXT, url TEXT, media_key BLOB, file_sha256 BLOB, file_enc_sha256 BLOB, file_length INTEGER, PRIMARY KEY (id, chat_jid));`);
    m.prepare('INSERT INTO chats VALUES (?, ?, ?)').run(
      ASHA,
      'Asha',
      '2026-12-17 15:30:00+05:30',
    );
    const add = m.prepare(
      'INSERT INTO messages (id, chat_jid, sender, content, timestamp, is_from_me, media_type) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    add.run(
      'a',
      ASHA,
      '919800000001',
      'Hello',
      '2026-12-17 15:20:00+05:30',
      0,
      null,
    );
    add.run(
      'b',
      ASHA,
      '919811111111',
      'Hi Asha',
      '2026-12-17 15:21:00+05:30',
      1,
      null,
    );
    add.run(
      'c',
      ASHA,
      '919800000001',
      '',
      '2026-12-17 15:22:00+05:30',
      0,
      'image',
    );
    m.close();
    const w = new DatabaseSync(join(dir, 'whatsapp.db'));
    w.exec('CREATE TABLE whatsmeow_device (jid TEXT, lid TEXT)');
    w.prepare('INSERT INTO whatsmeow_device VALUES (?, ?)').run(
      '919811111111:12@s.whatsapp.net',
      '55555:7@lid',
    );
    w.close();
    return dir;
  }

  it('reads new messages, recent context and the owner’s own ids', () => {
    const source = bridgeMessages(bridgeStore());
    source.check();
    expect(source.latestRowid()).toBe(3);
    const fresh = source.readNew(1);
    expect(fresh.map((m) => [m.rowid, m.text, m.fromMe, m.chatName])).toEqual([
      [2, 'Hi Asha', true, 'Asha'],
      [3, '[image]', false, 'Asha'],
    ]);
    expect(fresh[0].at).toBe('2026-12-17T09:51:00.000Z');
    expect(source.recent(ASHA, 2).map((l) => [l.from, l.text])).toEqual([
      ['You', 'Hi Asha'],
      ['919800000001', '[image]'],
    ]);
    expect(source.me()).toEqual(['919811111111', '55555']);
  });

  it('lists the chats to pick from, and nothing when there is no store', () => {
    expect(bridgeChats(bridgeStore())).toEqual([
      {
        jid: ASHA,
        name: 'Asha',
        group: false,
        lastMessageAt: '2026-12-17T10:00:00.000Z',
      },
    ]);
    expect(bridgeChats('/nonexistent/store')).toEqual([]);
  });

  it('names a chat the bridge knows only by number from the contact list', () => {
    const dir = bridgeStore();
    const LID = '79126232858649@lid';
    const m = new DatabaseSync(join(dir, 'messages.db'));
    const chat = m.prepare('INSERT INTO chats VALUES (?, ?, ?)');
    chat.run(LID, '79126232858649', '2026-12-18 10:00:00+05:30');
    chat.run('919800000009@s.whatsapp.net', null, '2026-12-16 10:00:00+05:30');
    m.prepare(
      'INSERT INTO messages (id, chat_jid, sender, content, timestamp, is_from_me) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('z', LID, '79126232858649', 'Hi', '2026-12-18 10:00:00+05:30', 0);
    m.close();
    const w = new DatabaseSync(join(dir, 'whatsapp.db'));
    w.exec(`CREATE TABLE whatsmeow_contacts (our_jid TEXT, their_jid TEXT, first_name TEXT, full_name TEXT, push_name TEXT, business_name TEXT);
      CREATE TABLE whatsmeow_lid_map (lid TEXT, pn TEXT);`);
    w.prepare('INSERT INTO whatsmeow_contacts VALUES (?, ?, ?, ?, ?, ?)').run(
      'me',
      '919800000005@s.whatsapp.net',
      'Ravi',
      'Ravi Kumar',
      'rk',
      null,
    );
    w.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run(
      '79126232858649',
      '919800000005',
    );
    w.close();
    expect(bridgeChats(dir).map((item) => item.name)).toEqual([
      'Ravi Kumar',
      'Asha',
      '+919800000009',
    ]);
    expect(bridgeMessages(dir).readNew(3)[0].chatName).toBe('Ravi Kumar');
  });

  it('says what is wrong when the store is missing', () => {
    expect(() =>
      bridgeMessages(join(tmpdir(), 'opendots-nowhere')).check(),
    ).toThrow('WHATSAPP_STORE_DIR');
    expect(bridgeMessages(join(tmpdir(), 'opendots-nowhere')).me()).toEqual([]);
  });
});
