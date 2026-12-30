import { describe, expect, it } from 'vitest';
import { cachedCatalog, parseCatalog } from '../src/server/claude-catalog.js';

const output = `Checking MCP server health…

claude.ai Microsoft 365: https://microsoft365.mcp.claude.com/mcp - ✔ Connected
claude.ai Notion: https://mcp.notion.com/mcp - ! Needs authentication
sentry: https://mcp.sentry.dev/mcp?token=secret - ✔ Connected
whatsapp: /Users/me/.local/bin/uv --directory /x --key sk-secret run main.py - ✔ Connected
broken: bun run /x/index.ts - ✗ Failed to connect
`;

describe('Claude Code catalog', () => {
  const entries = parseCatalog(output);
  it('tells local, remote and account servers apart', () => {
    expect(entries.map((e) => [e.name, e.kind, e.health])).toEqual([
      ['claude.ai Microsoft 365', 'account', 'connected'],
      ['claude.ai Notion', 'account', 'needs_auth'],
      ['sentry', 'remote', 'connected'],
      ['whatsapp', 'local', 'connected'],
      ['broken', 'local', 'failed'],
    ]);
  });
  it('never keeps arguments or query strings', () => {
    const text = JSON.stringify(entries);
    expect(text).not.toContain('secret');
    expect(entries[3].program).toBe('uv');
  });
  it('caches, and offers nothing when Claude Code is missing', async () => {
    let calls = 0;
    const catalog = cachedCatalog(async () => {
      calls++;
      return output;
    });
    await catalog();
    await catalog();
    expect(calls).toBe(1);
    expect(
      await cachedCatalog(async () => {
        throw new Error('ENOENT');
      })(),
    ).toEqual([]);
  });
});
