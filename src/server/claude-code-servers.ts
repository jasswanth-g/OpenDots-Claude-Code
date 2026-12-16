import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';

// Local (stdio) MCP servers the owner already set up in Claude Code, read
// from its user config so a Dot can reuse them without connecting again.
//
// A Dot's connection stores only the server's name. The command is read from
// the config each time it runs, so the API can never be used to make OpenDots
// start a program the owner did not already register with Claude Code.

const SCHEME = 'claude-code:';

export interface LocalServer {
  command: string;
  args: string[];
  env: Record<string, string>;
}
export type LocalServers = () => Record<string, LocalServer>;

const entry = z.object({
  type: z.string().optional(),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
});

export const claudeLocalServers: LocalServers = () => {
  let config: unknown;
  try {
    config = JSON.parse(
      readFileSync(
        join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'),
        'utf8',
      ),
    );
  } catch {
    // No Claude Code on this machine (for example in Docker): nothing to offer.
    return {};
  }
  const servers = z
    .object({ mcpServers: z.record(z.string(), z.unknown()) })
    .safeParse(config);
  if (!servers.success) return {};
  const local: Record<string, LocalServer> = {};
  for (const [name, value] of Object.entries(servers.data.mcpServers)) {
    const parsed = entry.safeParse(value);
    // Remote (http, sse) servers go through the URL form instead.
    if (parsed.success && (parsed.data.type ?? 'stdio') === 'stdio')
      local[name] = parsed.data;
  }
  return local;
};

export const claudeServerUrl = (name: string) =>
  `${SCHEME}${encodeURIComponent(name)}`;

export const claudeServerName = (url: string) =>
  url.startsWith(SCHEME)
    ? decodeURIComponent(url.slice(SCHEME.length))
    : undefined;

// What the owner picks from: names and the program, never arguments or env,
// which can hold paths and secrets.
export const describeLocalServers = (servers: Record<string, LocalServer>) =>
  Object.entries(servers).map(([name, server]) => ({
    name,
    program: basename(server.command),
  }));
