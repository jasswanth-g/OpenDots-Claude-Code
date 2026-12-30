import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import type { ClaudeCatalogEntry } from '../shared/claude-catalog-types.js';

// Every MCP server Claude Code can see, read from `claude mcp list`: ones
// the owner added, ones plugins bring, and the Claude account's connectors.
// Only names, web addresses and program names are kept: a local server's
// arguments can hold paths and secrets, so they are dropped here.

export type RunClaude = (args: string[]) => Promise<string>;

export const runClaude =
  (executable: string, cwd?: string): RunClaude =>
  (args) =>
    new Promise((resolve, reject) =>
      execFile(
        executable,
        args,
        { timeout: 40_000, cwd, maxBuffer: 1_000_000 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      ),
    );

const health = (text: string): ClaudeCatalogEntry['health'] =>
  /connected/i.test(text) && !/not connected/i.test(text)
    ? 'connected'
    : /auth/i.test(text)
      ? 'needs_auth'
      : 'failed';

export function parseCatalog(output: string): ClaudeCatalogEntry[] {
  const entries: ClaudeCatalogEntry[] = [];
  for (const line of output.split('\n')) {
    const match = /^(.+?): (.+) - ([^-]*\S.*)$/.exec(line.trim());
    if (!match) continue;
    const [, name, target, status] = match;
    const base = { name, health: health(status) };
    if (/^https?:\/\//.test(target)) {
      let url = target.trim();
      try {
        const parsed = new URL(url);
        url = `${parsed.origin}${parsed.pathname}`;
      } catch {
        continue;
      }
      entries.push({
        ...base,
        kind: name.startsWith('claude.ai ') ? 'account' : 'remote',
        url,
      });
    } else {
      entries.push({
        ...base,
        kind: 'local',
        program: basename(target.trim().split(/\s+/)[0]),
      });
    }
  }
  return entries;
}

// `claude mcp list` starts every server to check it, so keep the answer a
// minute instead of running it on each visit.
export const cachedCatalog = (run: RunClaude, ttlMs = 60_000) => {
  let saved: { at: number; entries: ClaudeCatalogEntry[] } | undefined;
  return async () => {
    if (saved && Date.now() - saved.at < ttlMs) return saved.entries;
    try {
      const entries = parseCatalog(await run(['mcp', 'list']));
      saved = { at: Date.now(), entries };
      return entries;
    } catch {
      // No Claude Code on this machine: nothing to offer.
      return saved?.entries ?? [];
    }
  };
};
