import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MessengerWatchers } from '../src/server/messenger-watchers.js';
import type { NotificationSource } from '../src/server/teams-notifications.js';
import type {
  MessageSource,
  WhatsAppMessage,
} from '../src/server/whatsapp-messages.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import type { MessengerSettings } from '../src/shared/messenger-types.js';

const ASHA = '919800000001@s.whatsapp.net';
const RAVI = '919800000002@s.whatsapp.net';

function fixture(env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'opendots-watchers-'));
  const workspace = new WorkspaceStore(':memory:', 'owner');
  const dotId = workspace.dots()[0].id;
  const feed: WhatsAppMessage[] = [];
  let storeReady = true;
  const messages: MessageSource = {
    check: vi.fn(() => {
      if (!storeReady) throw new Error(`No messages.db in ${dir}.`);
    }),
    latestRowid: vi.fn(() => 1),
    readNew: vi.fn((after: number) => feed.filter((m) => m.rowid > after)),
    recent: vi.fn(() => []),
    me: vi.fn(() => []),
  };
  const notifications: NotificationSource = {
    check: vi.fn(() => {
      throw new Error('macOS blocks the notification database.');
    }),
    latestId: vi.fn(() => 0),
    readNew: vi.fn(() => []),
  };
  const assistant = {
    createConversation: vi.fn(async (_dot: string, title: string) => {
      workspace.bindThread('thread-1', dotId, title);
      return { id: 'thread-1' };
    }),
    turn: vi.fn(async () => 'Will do.'),
  };
  const watchers = new MessengerWatchers({
    workspace,
    assistant: assistant as never,
    report: vi.fn(),
    env,
    storeDir: dir,
    stateDir: dir,
    messages: () => messages,
    notifications: () => notifications,
    chats: () => [
      { jid: ASHA, name: 'Asha', group: false },
      { jid: RAVI, name: 'Ravi', group: false },
    ],
    banner: vi.fn(),
  });
  const choice = (
    extra: Partial<MessengerSettings['whatsapp']> = {},
  ): MessengerSettings => ({
    dotId,
    whatsapp: { enabled: true, chats: [ASHA], groups: 'mentioned', ...extra },
    teams: { enabled: false, people: [] },
  });
  return {
    workspace,
    dotId,
    messages,
    watchers,
    choice,
    setStore: (ready: boolean) => (storeReady = ready),
  };
}

describe('Messenger watchers', () => {
  it('is off until the owner chooses, and offers the chats to pick from', () => {
    const f = fixture();
    f.watchers.start();
    const setup = f.watchers.setup();
    expect(setup.settings.whatsapp.enabled).toBe(false);
    expect(setup.settings.teams.enabled).toBe(false);
    expect(setup.chats.map((chat) => chat.name)).toEqual(['Asha', 'Ravi']);
    expect(f.messages.check).not.toHaveBeenCalled();
    f.watchers.stop();
  });

  it('takes its first values from the old variables, with chat names as ids', () => {
    const f = fixture({
      WHATSAPP_DOT_ID: 'old-dot',
      WHATSAPP_CHATS: 'asha, Someone else',
      WHATSAPP_GROUPS: 'off',
    });
    expect(f.watchers.settings()).toEqual({
      dotId: 'old-dot',
      whatsapp: {
        enabled: true,
        chats: [ASHA, 'Someone else'],
        groups: 'off',
      },
      teams: { enabled: false, people: [] },
    });
  });

  it('starts watching the moment a choice is saved, and stops when turned off', () => {
    const f = fixture();
    f.watchers.start();
    const setup = f.watchers.save(f.choice({ chats: [ASHA, ASHA, ' '] }));
    expect(setup.settings.whatsapp.chats).toEqual([ASHA]);
    expect(setup.problems).toEqual({});
    expect(f.messages.check).toHaveBeenCalledTimes(1);
    expect(f.workspace.messengerSettings()?.dotId).toBe(f.dotId);
    f.watchers.save(f.choice({ enabled: false }));
    expect(f.messages.check).toHaveBeenCalledTimes(1);
    f.watchers.stop();
  });

  it('refuses a choice that cannot work, and keeps the old one', () => {
    const f = fixture();
    expect(() => f.watchers.save({ ...f.choice(), dotId: '' })).toThrow(
      'Choose the Dot',
    );
    expect(() => f.watchers.save({ ...f.choice(), dotId: 'gone' })).toThrow(
      'no longer exists',
    );
    expect(() => f.watchers.save(f.choice({ chats: [] }))).toThrow(
      'at least one WhatsApp chat',
    );
    expect(f.workspace.messengerSettings()).toBeUndefined();
  });

  it('says why a watcher is not running, and brings it up once the cause is gone', () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      f.setStore(false);
      f.watchers.start();
      const setup = f.watchers.save({
        ...f.choice(),
        teams: { enabled: true, people: ['Asha'] },
      });
      expect(setup.problems.whatsapp).toContain('Connection tab');
      expect(setup.problems.teams).toContain('notification database');
      f.setStore(true);
      vi.advanceTimersByTime(31_000);
      expect(f.watchers.setup().problems.whatsapp).toBeUndefined();
      expect(f.watchers.setup().problems.teams).toContain(
        'notification database',
      );
      f.watchers.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
