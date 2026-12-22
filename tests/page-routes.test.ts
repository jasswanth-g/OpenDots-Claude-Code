import { afterEach, expect, it, vi } from 'vitest';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { Platform } from '../src/server/platform.js';
import { Runner } from '../src/server/runner.js';
import { createApp } from '../src/server/app.js';
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((fn) => fn()));
function fixture(ownerToken?: string, modelProvider?: 'claude-code') {
  const store = new Store(':memory:');
  const ws = new WorkspaceStore(':memory:', 'owner');
  cleanup.push(() => {
    store.close();
    ws.close();
  });
  const config = { mode: 'live' as const, baseUrl: 'https://example.com' };
  const platform = new Platform(store, ws, {
    baseUrl: config.baseUrl,
    voiceName: 'marin',
    slackUsers: [],
    runtimeUrl: '',
    modelProvider,
  });
  return {
    ws,
    platform,
    app: createApp({
      store,
      runner: new Runner(store, config),
      config,
      platform,
      ownerToken,
    }),
  };
}
const request = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

it('saves Learning settings through the owner API and rejects malformed container IDs', async () => {
  const { ws, app } = fixture();
  const dot = ws.dots()[0];
  const body = {
    name: dot.name,
    instructions: dot.instructions,
    researchAllowed: true,
    memoryAllowed: true,
    learningContainerId: 'research',
    skillDeliveryEnabled: true,
  };
  expect(
    (await app.request(`/api/dots/${dot.id}`, request(body, 'PUT'))).status,
  ).toBe(200);
  expect(ws.dot(dot.id)).toMatchObject({
    learningContainerId: 'research',
    skillDeliveryEnabled: true,
  });
  expect(
    (
      await app.request(
        `/api/dots/${dot.id}`,
        request({ ...body, learningContainerId: 'bad--id' }, 'PUT'),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await app.request(
        `/api/dots/${dot.id}`,
        request({ ...body, learningContainerId: null }, 'PUT'),
      )
    ).status,
  ).toBe(400);
  const created = await app.request(
    '/api/dots',
    request({ ...body, spaceId: dot.spaceId }),
  );
  expect(created.status).toBe(201);
  expect(await created.json()).toMatchObject({
    learningContainerId: 'research',
    skillDeliveryEnabled: true,
  });
  const privateApp = fixture('owner-secret');
  expect(
    (
      await privateApp.app.request(
        `/api/dots/${privateApp.ws.dots()[0].id}`,
        request(body, 'PUT'),
      )
    ).status,
  ).toBe(401);
});
it('saves a per-Dot model only from the choices the provider offers', async () => {
  const { ws, app } = fixture(undefined, 'claude-code');
  const dot = ws.dots()[0];
  const body = {
    name: dot.name,
    instructions: dot.instructions,
    researchAllowed: true,
    memoryAllowed: true,
  };
  const put = (app: ReturnType<typeof fixture>['app'], id: string, b: object) =>
    app.request(`/api/dots/${id}`, request(b, 'PUT'));
  const workspace = await (await app.request('/api/workspace')).json();
  expect(workspace.setup.modelChoices).toEqual([
    'fable',
    'opus',
    'sonnet',
    'haiku',
  ]);
  expect((await put(app, dot.id, { ...body, model: 'opus' })).status).toBe(200);
  expect(ws.dot(dot.id)?.model).toBe('opus');
  // Leaving the model out keeps it; null goes back to the server default.
  expect((await put(app, dot.id, body)).status).toBe(200);
  expect(ws.dot(dot.id)?.model).toBe('opus');
  expect((await put(app, dot.id, { ...body, model: 'gpt-5' })).status).toBe(
    400,
  );
  expect((await put(app, dot.id, { ...body, model: null })).status).toBe(200);
  expect(ws.dot(dot.id)?.model).toBeNull();
  const created = await app.request(
    '/api/dots',
    request({ ...body, spaceId: dot.spaceId, model: 'haiku' }),
  );
  expect(created.status).toBe(201);
  expect((await created.json()).model).toBe('haiku');
  // The OpenAI-compatible provider has no known model list.
  const openai = fixture();
  const other = openai.ws.dots()[0];
  expect(
    (await put(openai.app, other.id, { ...body, model: 'opus' })).status,
  ).toBe(400);
  expect((await put(openai.app, other.id, body)).status).toBe(200);
});
it('saves the Google Docs a Dot may read as one canonical link per document', async () => {
  const { ws, app } = fixture();
  const dot = ws.dots()[0];
  const body = {
    name: dot.name,
    instructions: dot.instructions,
    researchAllowed: true,
    memoryAllowed: true,
  };
  const put = (b: object) =>
    app.request(`/api/dots/${dot.id}`, request(b, 'PUT'));
  const id = '1CLz6Qn2v_xpTnKOfVOmIY2M_vATW0tiHt6nhORoG_KQ';
  expect(ws.dot(dot.id)?.googleDocs).toEqual([]);
  expect(
    (
      await put({
        ...body,
        googleDocs: [
          `https://docs.google.com/document/d/${id}/edit?tab=t.abc&usp=sharing`,
          `https://docs.google.com/document/d/${id}/view`,
        ],
      })
    ).status,
  ).toBe(200);
  const saved = [`https://docs.google.com/document/d/${id}/edit?tab=t.abc`];
  expect(ws.dot(dot.id)?.googleDocs).toEqual(saved);
  // Leaving the list out keeps it; an empty list removes all access.
  expect((await put(body)).status).toBe(200);
  expect(ws.dot(dot.id)?.googleDocs).toEqual(saved);
  const rejected = await put({
    ...body,
    googleDocs: ['https://example.com/document/d/' + id],
  });
  expect(rejected.status).toBe(400);
  expect((await rejected.json()).error).toContain('docs.google.com');
  expect(ws.dot(dot.id)?.googleDocs).toEqual(saved);
  expect((await put({ ...body, googleDocs: [] })).status).toBe(200);
  expect(ws.dot(dot.id)?.googleDocs).toEqual([]);
  const created = await app.request(
    '/api/dots',
    request({ ...body, spaceId: dot.spaceId, googleDocs: saved }),
  );
  expect(created.status).toBe(201);
  expect((await created.json()).googleDocs).toEqual(saved);
});
it('supports manual pages without credentials and returns validation, scope and conflict statuses', async () => {
  const { ws, app } = fixture();
  const space = ws.spaces()[0].id;
  const path = `/api/spaces/${space}/pages`;
  expect((await app.request(path, request({ title: '' }))).status).toBe(400);
  expect((await app.request('/api/spaces/missing/pages')).status).toBe(404);
  const result = await app.request(path, request({ title: 'Document' }));
  expect(result.status).toBe(201);
  const page = await result.json();
  expect(
    (
      await app.request(
        `${path}/${page.id}`,
        request({ expectedRevision: 1, content: 'First' }, 'PATCH'),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await app.request(
        `${path}/${page.id}`,
        request({ expectedRevision: 1, content: 'Stale' }, 'PATCH'),
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await app.request(
        `${path}/${page.id}/conversation`,
        request({ dotId: ws.dots()[0].id }),
      )
    ).status,
  ).toBe(503);
  expect(ws.pages.get(space, page.id).content).toBe('First');
  expect(
    (
      await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      })
    ).status,
  ).toBe(400);
});
it('keeps page routes behind owner authentication and browser origin checks', async () => {
  const { ws, app } = fixture('owner-secret');
  const path = `/api/spaces/${ws.spaces()[0].id}/pages`;
  expect((await app.request(path)).status).toBe(401);
  expect(
    (
      await app.request(path, {
        headers: { Authorization: 'Bearer owner-secret' },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await app.request(path, {
        ...request({ title: 'Cross-origin' }),
        headers: {
          Authorization: 'Bearer owner-secret',
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
      })
    ).status,
  ).toBe(403);
});

it('saves reviewed drafts once and rechecks the Dot’s Space access', async () => {
  const { ws, app } = fixture();
  const dot = ws.dots()[0];
  ws.bindThread('review-thread', dot.id, 'Review');
  const draft = {
    title: 'Launch brief',
    content: 'A reviewed draft.',
    spaceId: dot.spaceId,
    toolCallId: 'review-1',
  };
  const path = '/api/conversations/review-thread/reviewed-page';
  const first = await app.request(path, request(draft));
  expect(first.status).toBe(201);
  const saved = await first.json();
  const retry = await app.request(path, request(draft));
  expect((await retry.json()).id).toBe(saved.id);
  expect(
    (await app.request(path, request({ ...draft, title: '  Launch brief  ' })))
      .status,
  ).toBe(201);
  expect(saved.reviewDraft).toEqual({
    title: draft.title,
    content: draft.content,
    spaceId: dot.spaceId,
  });
  for (const changed of [
    { ...draft, title: 'Different title' },
    { ...draft, content: 'Different content.' },
  ]) {
    const conflict = await app.request(path, request(changed));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      error: expect.stringContaining('different draft'),
    });
  }
  expect(ws.pages.list(dot.spaceId)).toHaveLength(1);
  ws.pages.update(dot.spaceId, saved.id, {
    expectedRevision: 1,
    content: 'The saved page was edited later.',
  });
  const restored = await app.request(`${path}/review-1`);
  expect(await restored.json()).toMatchObject({
    content: 'The saved page was edited later.',
    reviewDraft: {
      title: draft.title,
      content: draft.content,
      spaceId: dot.spaceId,
    },
  });
  const retryAfterEdit = await app.request(path, request(draft));
  expect((await retryAfterEdit.json()).id).toBe(saved.id);
  const authorizedOther = ws.createSpace('Authorized other', '');
  ws.updateDot(dot.id, {
    ...dot,
    spaceIds: [dot.spaceId, authorizedOther.id],
  });
  expect(
    (
      await app.request(
        path,
        request({ ...draft, spaceId: authorizedOther.id }),
      )
    ).status,
  ).toBe(409);
  const other = ws.createSpace('Other', '');
  ws.updateDot(dot.id, { ...dot, spaceId: other.id, spaceIds: [other.id] });
  expect((await app.request(path, request(draft))).status).toBe(403);
  expect(ws.pages.list(dot.spaceId)).toHaveLength(1);
});

it('restores review receipts through the owner API with current thread and Space authorization', async () => {
  const { ws, app } = fixture('owner-secret');
  const dot = ws.dots()[0];
  ws.bindThread('review-restore', dot.id, 'Review');
  const base = '/api/conversations/review-restore/reviewed-page';
  const headers = { Authorization: 'Bearer owner-secret' };
  expect((await app.request(`${base}/call`)).status).toBe(401);
  expect(
    await (await app.request(`${base}/call`, { headers })).json(),
  ).toBeNull();
  const saved = ws.pages.createReviewed(
    dot.spaceId,
    { title: 'Saved', content: 'Evidence' },
    'review-restore',
    'call',
  );
  expect(
    await (await app.request(`${base}/call`, { headers })).json(),
  ).toMatchObject({ id: saved.id, spaceId: dot.spaceId });
  ws.bindThread('other-thread', dot.id, 'Other');
  expect(
    await (
      await app.request('/api/conversations/other-thread/reviewed-page/call', {
        headers,
      })
    ).json(),
  ).toBeNull();
  expect(
    (
      await app.request(
        '/api/conversations/missing-thread/reviewed-page/call',
        { headers },
      )
    ).status,
  ).not.toBe(200);
  const other = ws.createSpace('Other', '');
  ws.updateDot(dot.id, { ...dot, spaceId: other.id, spaceIds: [other.id] });
  expect((await app.request(`${base}/call`, { headers })).status).toBe(403);
});

it('answers malformed JSON and invalid Space access with 400 on workspace routes', async () => {
  const { ws, app } = fixture();
  const dot = ws.dots()[0];
  for (const path of ['/api/spaces', '/api/dots', '/api/conversations']) {
    const response = await app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    });
    expect(response.status).toBe(400);
  }
  const body = {
    name: dot.name,
    instructions: dot.instructions,
    researchAllowed: true,
    memoryAllowed: true,
  };
  expect(
    (
      await app.request(
        '/api/dots',
        request({ ...body, spaceId: 'missing-space' }),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await app.request(
        `/api/dots/${dot.id}`,
        request({ ...body, spaceIds: ['missing-space'] }, 'PUT'),
      )
    ).status,
  ).toBe(400);
});

it('keeps upstream JSON parsing failures on workspace routes as 503', async () => {
  const { ws, app } = fixture();
  vi.spyOn(ws, 'createSpace').mockImplementation(() => {
    throw new SyntaxError('Unexpected token in upstream response');
  });
  const response = await app.request(
    '/api/spaces',
    request({ name: 'Valid', description: '' }),
  );
  expect(response.status).toBe(503);
});

it('deletes pages through the API and returns 404 for missing pages or spaces', async () => {
  const { ws, app } = fixture();
  const space = ws.spaces()[0].id;
  const page = ws.pages.create(space, { title: 'To Delete' });
  const path = `/api/spaces/${space}/pages/${page.id}`;

  const res = await app.request(path, request(undefined, 'DELETE'));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  expect(ws.pages.list(space)).toHaveLength(0);

  const missing = await app.request(path, request(undefined, 'DELETE'));
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({
    error: 'Page not found in this Space.',
  });

  const missingSpace = await app.request(
    `/api/spaces/missing-space/pages/${page.id}`,
    request(undefined, 'DELETE'),
  );
  expect(missingSpace.status).toBe(404);
  expect(await missingSpace.json()).toEqual({ error: 'Space not found.' });
});

it('reports a deleted reviewed page instead of failing or recreating it', async () => {
  const { ws, app } = fixture();
  const dot = ws.dots()[0];
  ws.bindThread('review-deleted', dot.id, 'Review');
  const base = '/api/conversations/review-deleted/reviewed-page';
  const saved = ws.pages.createReviewed(
    dot.spaceId,
    { title: 'Saved', content: 'Evidence' },
    'review-deleted',
    'call',
  );
  expect(ws.pages.delete(dot.spaceId, saved.id)).toBe(true);
  expect(await (await app.request(`${base}/call`)).json()).toEqual({
    deleted: true,
    pageId: saved.id,
    spaceId: dot.spaceId,
    reviewDraft: {
      title: 'Saved',
      content: 'Evidence',
      spaceId: dot.spaceId,
    },
  });
  const retry = await app.request(
    base,
    request(
      {
        title: 'Saved',
        content: 'Evidence',
        spaceId: dot.spaceId,
        toolCallId: 'call',
      },
      'POST',
    ),
  );
  expect(retry.status).toBe(404);
  expect(ws.pages.list(dot.spaceId)).toHaveLength(0);
});

it.each([
  ['GET', '/reviewed-page/tool'],
  ['POST', '/reviewed-page'],
  ['GET', '/page-context'],
  ['POST', '/page'],
])(
  'returns 404 for an unknown conversation on %s %s',
  async (method, suffix) => {
    const { ws, app } = fixture();
    const body =
      suffix === '/reviewed-page'
        ? {
            title: 'Draft',
            content: 'Text',
            spaceId: ws.spaces()[0].id,
            toolCallId: 'tool',
          }
        : { title: 'Draft' };
    const response = await app.request(
      `/api/conversations/missing${suffix}`,
      method === 'GET' ? undefined : request(body),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'Conversation does not belong to this Dot and owner.',
    });
  },
);

it.each([
  new Error('Provider secret'),
  new SyntaxError('Unexpected token in provider secret'),
])(
  'keeps real Intelligence failures as 503 without exposing details: %s',
  async (error) => {
    const { ws, app, platform } = fixture();
    ws.bindThread('valid-thread', ws.dots()[0].id, 'Conversation');
    vi.spyOn(platform.pages, 'saveConversation').mockRejectedValueOnce(error);
    const response = await app.request(
      '/api/conversations/valid-thread/page',
      request({ title: 'Draft' }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error:
        'Page operation could not complete. Check Intelligence setup or retry; your draft has not been discarded.',
    });
  },
);

it('keeps page conversation response parsing failures as 503', async () => {
  const { ws, app, platform } = fixture();
  const dot = ws.dots()[0];
  const page = ws.pages.create(dot.spaceId, { title: 'Document' });
  vi.spyOn(platform.pages, 'conversation').mockRejectedValueOnce(
    new SyntaxError('Unexpected token in provider secret'),
  );
  const response = await app.request(
    `/api/spaces/${dot.spaceId}/pages/${page.id}/conversation`,
    request({ dotId: dot.id }),
  );
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    error:
      'Page operation could not complete. Check Intelligence setup or retry; your draft has not been discarded.',
  });
});

it.each([
  ['POST', '/spaces/space/pages'],
  ['PATCH', '/spaces/space/pages/page'],
  ['POST', '/spaces/space/pages/page/conversation'],
  ['POST', '/conversations/thread/reviewed-page'],
  ['POST', '/conversations/thread/page'],
])(
  'rejects malformed request JSON before any page operation on %s %s',
  async (method, path) => {
    const { app, platform, ws } = fixture();
    const conversation = vi.spyOn(platform.pages, 'conversation');
    const save = vi.spyOn(platform.pages, 'saveConversation');
    const create = vi.spyOn(ws.pages, 'create');
    const update = vi.spyOn(ws.pages, 'update');
    const review = vi.spyOn(ws.pages, 'createReviewed');
    const response = await app.request(`/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    });
    expect(response.status).toBe(400);
    for (const operation of [conversation, save, create, update, review])
      expect(operation).not.toHaveBeenCalled();
  },
);

it('answers 404, not 503, for a conversation or call that does not exist', async () => {
  const { app } = fixture();
  for (const path of [
    '/api/conversations/missing/capture',
    '/api/voice/calls/missing',
  ]) {
    const response = await app.request(path);
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: string }).error).toMatch(
      /not found|does not belong/,
    );
  }
});

it('deletes a conversation with everything stored for it, and refuses the ones in use', async () => {
  const { ws, platform, app } = fixture();
  const dot = ws.dots()[0];
  const deleted: unknown[] = [];
  let failWith: unknown;
  Object.assign(platform, {
    intelligence: {
      deleteThread: async (params: unknown) => {
        if (failWith) throw failWith;
        deleted.push(params);
      },
    },
  });
  const remove = (id: string) =>
    app.request(`/api/conversations/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
    });

  ws.bindThread('chat', dot.id, 'Chat');
  ws.bindThread('other', dot.id, 'Other');
  ws.saveCapture('chat', { text: 'x' });
  ws.saveCapture('other', { text: 'y' });
  const call = ws.createCall('chat');

  // A live call blocks the delete; nothing is removed anywhere.
  const blocked = await remove('chat');
  expect(blocked.status).toBe(409);
  expect((await blocked.json()).error).toMatch(/call/i);
  expect(deleted).toEqual([]);
  ws.setCall(call.id, 'ended', '');

  // Intelligence failing keeps the local record.
  failWith = Object.assign(new Error('down'), { status: 500 });
  expect((await remove('chat')).status).toBe(502);
  expect(ws.conversations().map((t) => t.id)).toContain('chat');

  failWith = undefined;
  expect((await remove('chat')).status).toBe(200);
  expect(deleted).toEqual([
    { threadId: 'chat', userId: 'owner', agentId: dot.id },
  ]);
  expect(ws.conversations().map((t) => t.id)).toEqual(['other']);
  expect(ws.calls()).toEqual([]);
  expect(ws.capture('other')).toEqual({ text: 'y' });
  expect((await remove('chat')).status).toBe(404);

  // Already gone on Intelligence: the local record is still cleared.
  failWith = Object.assign(new Error('gone'), { status: 404 });
  expect((await remove('other')).status).toBe(200);
  expect(ws.conversations()).toEqual([]);
});

it('refuses to delete a page conversation or one a repeating task runs in', async () => {
  const { ws, platform, app } = fixture();
  const dot = ws.dots()[0];
  Object.assign(platform, { intelligence: { deleteThread: async () => {} } });
  const remove = (id: string) =>
    app.request(`/api/conversations/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
    });

  ws.bindThread('page-chat', dot.id, 'Page chat');
  const page = ws.pages.create(dot.spaceId, { title: 'Notes', content: '' });
  ws.pages.reserveThread(page.id, dot.id, 'page-chat');
  const pageChat = await remove('page-chat');
  expect(pageChat.status).toBe(409);
  expect((await pageChat.json()).error).toMatch(/page/i);

  ws.bindThread('task-chat', dot.id, 'Task chat');
  const task = platform.store.createTask('Check the news', 3600);
  ws.bindTask(task.id, 'task-chat');
  const taskChat = await remove('task-chat');
  expect(taskChat.status).toBe(409);
  expect((await taskChat.json()).error).toMatch(/scheduled task/i);
  expect(
    ws
      .conversations()
      .map((t) => t.id)
      .sort(),
  ).toEqual(['page-chat', 'task-chat']);
});
