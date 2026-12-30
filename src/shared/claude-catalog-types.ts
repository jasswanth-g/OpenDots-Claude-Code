// One MCP server Claude Code knows about, whoever set it up.
// local: a program on this machine (you or a plugin added it).
// remote: a web address you added to Claude Code.
// account: a connector from your Claude account (Outlook, Notion, Gmail...);
//   its sign-in lives with Claude, not on this machine.
export interface ClaudeCatalogEntry {
  name: string;
  kind: 'local' | 'remote' | 'account';
  // Remote and account servers only. Never has a query string.
  url?: string;
  // Local servers only: the program's name, never its arguments.
  program?: string;
  // What Claude Code reported on its last check.
  health: 'connected' | 'needs_auth' | 'failed';
}
