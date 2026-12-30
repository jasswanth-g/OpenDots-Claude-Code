import { describe, expect, it, vi } from 'vitest';
import {
  bridgeSender,
  messengerRoutes,
} from '../src/server/messenger-routes.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import type {
  MessengerInbox,
  MessengerSettings,
  MessengerSetup,
} from '../src/shared/messenger-types.js';

const ASHA = '919800000001@s.whatsapp.net';

function fixture(chats = ['Asha']) {
  const workspace = new WorkspaceStore(':memory:', 'owner');
  const sendWhatsApp = vi.fn(async (_jid: string, _text: string) => {});
  const setup = (): MessengerSetup => ({
    settings: {
      dotId: 'dot',
      whatsapp: { enabled: true, chats, groups: 'mentioned' },
      teams: { enabled: false, people: [] },
    },
    chats: [],
    problems: {},
  });
  const save = vi.fn((_settings: MessengerSettings) => setup());
  const app = messengerRoutes(workspace, {
    dotId: () => 'dot',
    chats: () => chats,
    sendWhatsApp,
    setup,
    save,
  });
  const add = (app: 'whatsapp' | 'teams' = 'whatsapp', chatName = 'Asha') =>
    workspace.addDraft({
      app,
      chatKey: app === 'whatsapp' ? `whatsapp:${ASHA}` : 'teams:asha',
      chatName,
      incoming: [
        { from: chatName, text: 'Status?', at: '2026-12-29T10:00:00Z' },
      ],
      text: 'Will share today.',
      status: 'waiting',
      threadId: 'thread-1',
    });
  const post = (path: string, body: unknown = {}) =>
    app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { workspace, sendWhatsApp, save, setup, app, add, post };
}

describe('Messenger routes', () => {
  it('lists waiting drafts apart from closed ones', async () => {
    const f = fixture();
    const draft = f.add();
    f.workspace.closeDraft(f.add('teams').id, 'dismissed');
    const inbox = (await (
      await f.app.request('/messenger')
    ).json()) as MessengerInbox;
    expect(inbox.waiting.map((item) => item.id)).toEqual([draft.id]);
    expect(inbox.dotId).toBe('dot');
    expect(inbox.recent.map((item) => item.status)).toEqual(['dismissed']);
  });

  it('sends the edited text to the chat and marks the draft sent', async () => {
    const f = fixture();
    const draft = f.add();
    const response = await f.post(`/messenger/drafts/${draft.id}/send`, {
      text: '  Will share by 5.  ',
    });
    expect(response.status).toBe(200);
    expect(f.sendWhatsApp).toHaveBeenCalledWith(ASHA, 'Will share by 5.');
    expect(f.workspace.draft(draft.id)).toMatchObject({
      status: 'sent',
      text: 'Will share by 5.',
    });
    // A second press cannot send it again.
    expect(
      (await f.post(`/messenger/drafts/${draft.id}/send`, { text: 'x' }))
        .status,
    ).toBe(409);
    expect(f.sendWhatsApp).toHaveBeenCalledTimes(1);
  });

  it('refuses an empty message, a chat that is no longer listed, and Teams', async () => {
    const f = fixture(['Ravi']);
    const draft = f.add();
    expect(
      (await f.post(`/messenger/drafts/${draft.id}/send`, { text: ' ' }))
        .status,
    ).toBe(400);
    expect(
      (await f.post(`/messenger/drafts/${draft.id}/send`, { text: 'Hi' }))
        .status,
    ).toBe(403);
    const teams = fixture();
    const other = teams.add('teams');
    expect(
      (await teams.post(`/messenger/drafts/${other.id}/send`, { text: 'Hi' }))
        .status,
    ).toBe(400);
    expect(
      (await f.post('/messenger/drafts/nope/send', { text: 'Hi' })).status,
    ).toBe(404);
    expect(f.sendWhatsApp).not.toHaveBeenCalled();
    expect(teams.sendWhatsApp).not.toHaveBeenCalled();
    expect(f.workspace.draft(draft.id)?.status).toBe('waiting');
  });

  it('keeps the draft waiting when the bridge fails, and says why', async () => {
    const f = fixture();
    const draft = f.add();
    f.sendWhatsApp.mockRejectedValue(new Error('The bridge is not running.'));
    const response = await f.post(`/messenger/drafts/${draft.id}/send`, {
      text: 'Hi',
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: 'The bridge is not running.',
    });
    expect(f.workspace.draft(draft.id)?.status).toBe('waiting');
  });

  it('dismisses a draft and marks a Teams one as sent by hand', async () => {
    const f = fixture();
    const first = f.add();
    const teams = f.add('teams');
    await f.post(`/messenger/drafts/${first.id}/dismiss`);
    await f.post(`/messenger/drafts/${teams.id}/sent`, { text: 'Edited.' });
    expect(f.workspace.draft(first.id)?.status).toBe('dismissed');
    expect(f.workspace.draft(teams.id)).toMatchObject({
      status: 'sent',
      text: 'Edited.',
    });
    expect(f.sendWhatsApp).not.toHaveBeenCalled();
  });
});

describe('Messenger settings routes', () => {
  const put = (f: ReturnType<typeof fixture>, body: unknown) =>
    f.app.request('/messenger/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('returns the choice and saves a new one', async () => {
    const f = fixture();
    const current = (await (
      await f.app.request('/messenger/settings')
    ).json()) as MessengerSetup;
    expect(current.settings.whatsapp.chats).toEqual(['Asha']);
    expect((await put(f, f.setup().settings)).status).toBe(200);
    expect(f.save).toHaveBeenCalledWith(f.setup().settings);
  });

  it('rejects a malformed choice, and passes on why a choice cannot work', async () => {
    const f = fixture();
    expect((await put(f, { dotId: 'dot' })).status).toBe(400);
    expect(f.save).not.toHaveBeenCalled();
    f.save.mockImplementation(() => {
      throw new Error('Choose the Dot that writes the drafts.');
    });
    const response = await put(f, f.setup().settings);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Choose the Dot that writes the drafts.',
    });
  });
});

describe('Bridge sender', () => {
  const reply = (body: unknown, ok = true) =>
    vi.fn(async () => ({
      ok,
      json: async () => body,
    })) as never as typeof fetch;

  it('posts the recipient and the text to the local bridge', async () => {
    const fetcher = reply({ success: true });
    await bridgeSender('http://127.0.0.1:8080', fetcher)(ASHA, 'Hi');
    expect(fetcher).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/api/send',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ recipient: ASHA, message: 'Hi' }),
      }),
    );
  });

  it('fails in plain words when the bridge is down or refuses', async () => {
    const down = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as never as typeof fetch;
    await expect(bridgeSender('http://x', down)(ASHA, 'Hi')).rejects.toThrow(
      'not running',
    );
    await expect(
      bridgeSender('http://x', reply({ success: false }, false))(ASHA, 'Hi'),
    ).rejects.toThrow('did not accept');
  });
});
