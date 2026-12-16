// A tiny local MCP server, started as a real process by the import test.
import process from 'node:process';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
const server = new McpServer({ name: 'notes', version: '1.0.0' });
server.registerTool(
  'read_note',
  {
    description: 'Read a note.',
    inputSchema: { id: z.string() },
    annotations: { readOnlyHint: true },
  },
  async ({ id }) => ({
    content: [
      {
        type: 'text',
        text: `note ${id} for ${process.env.NOTES_OWNER} secret=${process.env.OPENDOTS_TEST_SECRET ?? 'none'}`,
      },
    ],
  }),
);
server.registerTool(
  'write_note',
  { description: 'Write a note.', inputSchema: { text: z.string() } },
  async () => ({ content: [{ type: 'text', text: 'saved' }] }),
);
await server.connect(new StdioServerTransport());
