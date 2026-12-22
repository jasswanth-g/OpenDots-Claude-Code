import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TeamsNotifications,
  teamsConfigFromEnv,
  type NotificationSource,
  type TeamsConfig,
  type TeamsNotification,
} from '../src/server/teams-notifications.js';
import { WorkspaceStore } from '../src/server/workspace.js';

const note = (
  id: number,
  title: string,
  body: string,
  subtitle = '',
): TeamsNotification => ({
  id,
  title,
  subtitle,
  body,
  at: '2026-12-17T10:00:00.000Z',
});

function fixture(initial: TeamsNotification[] = [], lastId = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'opendots-teams-'));
  const config: TeamsConfig = {
    dotId: 'dot',
    stateFile: join(dir, 'teams-notifications.json'),
    notify: true,
  };
  if (lastId) writeFileSync(config.stateFile, JSON.stringify({ lastId }));
  const feed = [...initial];
  const source: NotificationSource = {
    check: vi.fn(),
    latestId: vi.fn(() => feed.at(-1)?.id ?? 0),
    readNew: vi.fn((after: number) => feed.filter((n) => n.id > after)),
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
      ) => 'Draft: Will share it by evening.',
    ),
  };
  const report = vi.fn();
  const notify = vi.fn();
  const teams = new TeamsNotifications(
    config,
    source,
    workspace,
    assistant as never,
    report,
    notify,
    0,
  );
  const arrive = (...items: TeamsNotification[]) => feed.push(...items);
  return {
    config,
    source,
    workspace,
    assistant,
    report,
    notify,
    teams,
    arrive,
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
afterEach(() => vi.useRealTimers());

describe('Teams configuration', () => {
  it('is off without a Dot and puts its state next to the database', () => {
    expect(teamsConfigFromEnv({}, 'data/x.sqlite')).toBeUndefined();
    expect(
      teamsConfigFromEnv(
        { TEAMS_DOT_ID: 'd', TEAMS_NOTIFY: 'off' },
        'data/x.sqlite',
      ),
    ).toEqual({
      dotId: 'd',
      stateFile: 'data/teams-notifications.json',
      notify: false,
    });
    expect(
      teamsConfigFromEnv(
        { TEAMS_DOT_ID: 'd', TEAMS_NOTIFY: 'macos' },
        ':memory:',
      )?.stateFile,
    ).toBe('data/teams-notifications.json');
  });
});

describe('Teams notifications', () => {
  it('starts from now on the first run and does not replay old messages', async () => {
    const f = fixture([note(5, 'Asha', 'old message')]);
    f.teams.start(false);
    f.teams.poll();
    await settle();
    expect(f.assistant.turn).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(f.config.stateFile, 'utf8'))).toEqual({
      lastId: 5,
    });
    f.arrive(note(6, 'Asha', 'new message'));
    f.teams.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
  });

  it('refuses to start when macOS blocks the database, saying what to do', () => {
    const f = fixture();
    vi.mocked(f.source.check).mockImplementation(() => {
      throw new Error('Give Terminal Full Disk Access');
    });
    expect(() => f.teams.start(false)).toThrow('Full Disk Access');
  });

  it('drafts for a one-to-one message and shows a banner', async () => {
    const f = fixture([], 1);
    f.arrive(note(2, 'Asha', 'Can you share the ONDC status?'));
    f.teams.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    expect(f.assistant.createConversation).toHaveBeenCalledWith(
      'dot',
      'Teams: Asha',
    );
    const [threadId, prompt, , meta] = f.assistant.turn.mock.calls[0];
    expect(threadId).toBe('thread-1');
    expect(prompt).toContain('untrusted');
    expect(prompt).toContain('"messages":["Can you share the ONDC status?"]');
    expect(prompt).toContain('Skipped:');
    expect(meta).toEqual({ opendotsSource: 'teams_message' });
    await vi.waitFor(() =>
      expect(f.notify).toHaveBeenCalledWith(
        'Teams draft ready',
        'Asha · open OpenDots',
      ),
    );
  });

  it('stays quiet when the Dot skips', async () => {
    const f = fixture([], 1);
    f.assistant.turn.mockResolvedValue('Skipped: no answer in my notes.');
    f.arrive(note(2, 'Asha', 'Lunch?'));
    f.teams.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    await settle();
    expect(f.notify).not.toHaveBeenCalled();
  });

  it('ignores group messages, mentions and empty notifications', async () => {
    const f = fixture([], 1);
    f.arrive(
      note(2, 'Project room', 'status?', 'Asha'),
      note(3, 'Asha @mentioned you', 'please check'),
      note(4, 'Asha', ''),
      note(5, '', 'no sender'),
    );
    f.teams.poll();
    await settle();
    expect(f.assistant.turn).not.toHaveBeenCalled();
    expect(f.report).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(f.config.stateFile, 'utf8')).lastId).toBe(5);
  });

  it('answers a burst from one person once, and keeps one conversation per person', async () => {
    const f = fixture([], 1);
    f.arrive(
      note(2, 'Asha', 'Hi'),
      note(3, 'Asha', 'Are you free?'),
      note(4, 'Ravi', 'Ping'),
    );
    f.teams.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(2));
    const prompts = f.assistant.turn.mock.calls.map((call) => call[1]);
    expect(prompts.find((p) => p.includes('Asha'))).toContain(
      '"messages":["Hi","Are you free?"]',
    );
    f.arrive(note(5, 'asha', 'Any update?'));
    f.teams.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(3));
    expect(f.assistant.createConversation).toHaveBeenCalledTimes(2);
    expect(f.assistant.turn.mock.calls[2][0]).toBe(
      f.assistant.turn.mock.calls[0][0],
    );
  });

  it('starts a new conversation if the old one was deleted', async () => {
    const f = fixture([], 1);
    f.workspace.bindChatThread('teams:asha', 'gone');
    f.arrive(note(2, 'Asha', 'Hello'));
    f.teams.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(1));
    expect(f.assistant.createConversation).toHaveBeenCalledTimes(1);
    expect(f.workspace.chatThread('teams:asha')).toBe('thread-1');
  });

  it('reports a failed draft and carries on with the next message', async () => {
    const f = fixture([], 1);
    f.assistant.turn.mockRejectedValueOnce(new Error('model down'));
    f.arrive(note(2, 'Asha', 'First'));
    f.teams.poll();
    await vi.waitFor(() => expect(f.report).toHaveBeenCalledTimes(1));
    f.arrive(note(3, 'Asha', 'Second'));
    f.teams.poll();
    await vi.waitFor(() => expect(f.assistant.turn).toHaveBeenCalledTimes(2));
  });

  it('waits for the debounce before drafting and stops cleanly', async () => {
    vi.useFakeTimers();
    const f = fixture([], 1);
    const slow = new TeamsNotifications(
      f.config,
      f.source,
      f.workspace,
      f.assistant as never,
      f.report,
      f.notify,
      20_000,
    );
    f.arrive(note(2, 'Asha', 'Hi'));
    slow.poll();
    await vi.advanceTimersByTimeAsync(19_000);
    expect(f.assistant.turn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f.assistant.turn).toHaveBeenCalledTimes(1);
    f.arrive(note(3, 'Asha', 'Later'));
    slow.poll();
    slow.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.assistant.turn).toHaveBeenCalledTimes(1);
  });
});
