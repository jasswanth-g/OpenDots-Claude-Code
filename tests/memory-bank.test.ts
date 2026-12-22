import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  memoryBankServer,
  openDotsMemoryBank,
} from '../src/mcp/memory-bank-server.js';
import { pageRoutes } from '../src/server/page-routes.js';
import { WorkspaceStore } from '../src/server/workspace.js';

const BASE = 'http://opendots.test';
const SHORT = `- Status: active\n- Updated: 2026-12-15\n\n## Open\n\n- [ ] One\n\n## Log\n\n- **2026-12-15** Started.\n`;
const long = () =>
  `- Status: active\n\n## Open\n\n- [ ] One\n\n## Log\n\n${Array.from({ length: 600 }, (_, i) => `- **2026-11-01** Entry ${i}: ${'detail '.repeat(12)}`).join('\n')}\n\n## Files\n\n- a.xlsx\n`;

async function fixture(options: { token?: string; space?: string } = {}) {
  const ws = new WorkspaceStore(':memory:', 'owner');
  const bank = ws.createSpace('Memory bank', '');
  const elsewhere = ws.createSpace('Everyday notes', '');
  const hidden = ws.pages.create(elsewhere.id, {
    title: 'Hidden',
    content: 'secret',
  });
  const short = ws.pages.create(bank.id, { title: 'ITC', content: SHORT });
  const big = ws.pages.create(bank.id, { title: 'TCPL', content: long() });
  const app = new Hono();
  app.get('/api/workspace', (c) => c.json({ spaces: ws.spaces() }));
  app.route('/api', pageRoutes({ workspace: ws } as never));
  const seen: Array<{ url: string; headers: Headers }> = [];
  const transport = vi.fn(
    async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, headers: new Headers(init?.headers) });
      return app.request(url.replace(BASE, ''), init);
    },
  );
  const memory = openDotsMemoryBank({
    url: BASE,
    space:
      options.space === 'by-id' ? bank.id : (options.space ?? 'memory bank'),
    token: options.token,
    transport: transport as unknown as typeof fetch,
  });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await memoryBankServer(memory).connect(serverSide);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const first = (result.content as Array<{ text: string }>)[0].text;
    return {
      error: !!result.isError,
      text: first,
      data: result.isError ? undefined : JSON.parse(first),
    };
  };
  return { ws, bank, hidden, short, big, call, client, seen, transport };
}
const closers: Array<() => void> = [];
afterEach(() => closers.splice(0).forEach((close) => close()));
const open = async (options?: Parameters<typeof fixture>[0]) => {
  const f = await fixture(options);
  closers.push(() => f.ws.close());
  return f;
};

describe('Memory bank connector', () => {
  it('offers the five tools, with the page conventions as instructions', async () => {
    const f = await open();
    expect(
      (await f.client.listTools()).tools.map((t) => t.name).sort(),
    ).toEqual([
      'create_page',
      'edit_page_section',
      'list_pages',
      'read_page',
      'search_pages',
    ]);
    expect(f.client.getInstructions()).toContain('newest first');
  });

  it('lists only the Memory bank Space', async () => {
    const f = await open();
    const { data } = await f.call('list_pages');
    expect(data.map((p: { title: string }) => p.title).sort()).toEqual([
      'ITC',
      'TCPL',
    ]);
    expect(JSON.stringify(data)).not.toContain('Hidden');
    expect((await f.call('read_page', { page: 'Hidden' })).text).toContain(
      'No page "Hidden"',
    );
  });

  it('finds the Space by id as well as by name', async () => {
    const byId = await open({ space: 'by-id' });
    expect((await byId.call('list_pages')).data).toHaveLength(2);
    const byName = await open({ space: 'MEMORY BANK' });
    expect((await byName.call('list_pages')).data).toHaveLength(2);
  });

  it('reads a short page whole and a long page as an outline, then a section in parts', async () => {
    const f = await open();
    const short = (await f.call('read_page', { page: 'itc' })).data;
    expect(short).toMatchObject({ title: 'ITC', revision: 1, content: SHORT });
    const outline = (await f.call('read_page', { page: 'TCPL' })).data;
    expect(outline).not.toHaveProperty('content');
    expect(outline.outline.map((s: { section: string }) => s.section)).toEqual([
      '(top)',
      '## Open',
      '## Log',
      '## Files',
    ]);
    const part = (
      await f.call('read_page', { page: f.big.id, section: '## Log' })
    ).data;
    expect(part.text.length).toBe(20000);
    expect(part.nextOffset).toBe(20000);
    expect(
      (await f.call('read_page', { page: 'TCPL', section: '## Nope' })).error,
    ).toBe(true);
  });

  it('adds a log entry to a long page without a revision and leaves the rest alone', async () => {
    const f = await open();
    const before = f.ws.pages.get(f.bank.id, f.big.id).content;
    const { data } = await f.call('edit_page_section', {
      page: 'TCPL',
      section: '## Log',
      mode: 'prepend',
      content: '- **2026-12-22** probe',
    });
    expect(data).toMatchObject({ title: 'TCPL', revision: 2 });
    expect(JSON.stringify(data).length).toBeLessThan(600);
    const after = f.ws.pages.get(f.bank.id, f.big.id).content;
    expect(after.replace('- **2026-12-22** probe\n', '')).toBe(before);
  });

  it('needs the revision to replace and refuses a stale one', async () => {
    const f = await open();
    const replace = {
      page: 'ITC',
      section: '## Open',
      mode: 'replace',
      content: '- [ ] Two',
    };
    expect((await f.call('edit_page_section', replace)).text).toContain(
      'needs the page revision',
    );
    await f.call('edit_page_section', {
      ...replace,
      mode: 'append',
      content: '- [ ] Extra',
    });
    const stale = await f.call('edit_page_section', {
      ...replace,
      expectedRevision: 1,
    });
    expect(stale.error).toBe(true);
    expect(stale.text).toContain('changed');
    const ok = await f.call('edit_page_section', {
      ...replace,
      expectedRevision: 2,
    });
    expect(ok.data.revision).toBe(3);
    expect(f.ws.pages.get(f.bank.id, f.short.id).content).toContain(
      '## Open\n\n- [ ] Two\n\n## Log',
    );
  });

  it('searches titles and text with the section each match is in', async () => {
    const f = await open();
    const { data } = await f.call('search_pages', { query: 'started' });
    expect(data).toEqual({
      matches: [
        { page: 'ITC', section: '## Log', line: '- **2026-12-15** Started.' },
      ],
      truncated: false,
    });
    expect(
      (await f.call('search_pages', { query: 'tcpl' })).data.matches[0],
    ).toMatchObject({
      section: '(title)',
    });
    const many = (await f.call('search_pages', { query: 'entry' })).data;
    expect(many.matches).toHaveLength(25);
    expect(many.truncated).toBe(true);
    expect(
      (await f.call('search_pages', { query: 'Hidden' })).data.matches,
    ).toEqual([]);
  });

  it('creates a page in the Memory bank', async () => {
    const f = await open();
    const { data } = await f.call('create_page', {
      title: 'New topic',
      content: '## Log\n',
    });
    expect(data).toMatchObject({ title: 'New topic', revision: 1 });
    expect(f.ws.pages.list(f.bank.id).map((p) => p.title)).toContain(
      'New topic',
    );
  });

  it('sends the owner token when one is set, and none otherwise', async () => {
    const withToken = await open({ token: 'secret-token' });
    await withToken.call('list_pages');
    expect(
      withToken.seen.every(
        (s) => s.headers.get('authorization') === 'Bearer secret-token',
      ),
    ).toBe(true);
    const without = await open();
    await without.call('list_pages');
    expect(without.seen.some((s) => s.headers.has('authorization'))).toBe(
      false,
    );
  });

  it('says what to do when OpenDots is not running or the Space is missing', async () => {
    const down = openDotsMemoryBank({
      url: BASE,
      space: 'Memory bank',
      transport: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });
    await expect(down.list()).rejects.toThrow('OpenDots is not running');
    const f = await open({ space: 'No such space' });
    const result = await f.call('list_pages');
    expect(result.error).toBe(true);
    expect(result.text).toContain(
      'Spaces: Everyday, Memory bank, Everyday notes.',
    );
  });
});
