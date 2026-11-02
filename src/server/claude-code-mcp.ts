import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  convertSchemaToJsonSchema,
  isStandardSchema,
  parseWithStandardSchema,
} from '@tanstack/ai';
import type { Context } from 'hono';

// The Claude Code CLI reaches a Dot's tools through this loopback MCP
// endpoint. Each run registers only the tools OpenDots granted that Dot for
// that turn, under an unguessable id and bearer token, and unregisters them
// when the run ends. Claude never sees the owner's own MCP configuration.

export const CLAUDE_MCP_SERVER_NAME = 'opendots';
export const CLAUDE_MCP_PREFIX = `mcp__${CLAUDE_MCP_SERVER_NAME}__`;
const CLIENT_TOOL_HOLD_MS = 3000;

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: unknown;
  // Server tools run here. Client tools (human review cards) have no
  // executor: calling one ends the turn so the web app can show the card.
  execute?: (input: unknown) => unknown;
}

interface RunHandlers {
  // A server tool finished; content is the exact JSON the UI card receives.
  toolResult(name: string, input: unknown, content: string): void;
  // Claude asked for a client tool; the run should end and wait for the owner.
  clientTool(name: string, input: unknown): void;
}

interface RegisteredRun {
  token: Buffer;
  tools: Map<string, BridgeTool>;
  handlers: RunHandlers;
}

type ToolLike = {
  name: string;
  description?: string;
  parameters?: unknown;
  inputSchema?: unknown;
  execute?: (input: never, context?: never) => unknown;
};

// Accepts CopilotKit `defineTool` definitions, TanStack server tools and the
// shared client tool descriptors, which all carry a name and a schema.
export function bridgeTool(tool: ToolLike, client = false): BridgeTool {
  const execute = tool.execute as ((input: unknown) => unknown) | undefined;
  if (!client && !execute)
    throw new Error(`Server tool has no executor: ${tool.name}`);
  return {
    name: tool.name,
    description: tool.description ?? tool.name,
    inputSchema: tool.parameters ?? tool.inputSchema,
    execute: client ? undefined : execute,
  };
}

function jsonSchema(schema: unknown): Record<string, unknown> {
  const converted = schema
    ? (convertSchemaToJsonSchema(
        schema as Parameters<typeof convertSchemaToJsonSchema>[0],
      ) as Record<string, unknown> | undefined)
    : undefined;
  const result = { ...(converted ?? {}) };
  delete result.$schema;
  // MCP requires an object schema at the top level.
  if (result.type !== 'object') return { type: 'object', properties: {} };
  return result;
}

function serialize(value: unknown) {
  if (typeof value === 'string') return value;
  return JSON.stringify(value ?? null);
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Tool failed.';
}

export class ClaudeToolRegistry {
  private runs = new Map<string, RegisteredRun>();

  register(tools: BridgeTool[], handlers: RunHandlers) {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    this.runs.set(id, {
      token: Buffer.from(token),
      tools: new Map(tools.map((tool) => [tool.name, tool])),
      handlers,
    });
    return { id, token, dispose: () => this.runs.delete(id) };
  }

  size() {
    return this.runs.size;
  }

  private authorize(c: Context): RegisteredRun | undefined {
    const run = this.runs.get(c.req.param('id') ?? '');
    if (!run) return undefined;
    const supplied = Buffer.from(
      c.req.header('authorization')?.replace(/^Bearer /, '') ?? '',
    );
    if (
      supplied.length !== run.token.length ||
      !timingSafeEqual(supplied, run.token)
    )
      return undefined;
    return run;
  }

  private server(run: RegisteredRun) {
    const server = new Server(
      { name: CLAUDE_MCP_SERVER_NAME, version: '1.0.0' },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [...run.tools.values()].map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: jsonSchema(tool.inputSchema) as {
          type: 'object';
          [key: string]: unknown;
        },
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const tool = run.tools.get(request.params.name);
      if (!tool)
        return {
          isError: true,
          content: [{ type: 'text', text: 'This tool is not available.' }],
        };
      const raw = request.params.arguments ?? {};
      if (!tool.execute) {
        run.handlers.clientTool(tool.name, raw);
        // The run stops the CLI within moments; holding the reply keeps
        // Claude from carrying on as if the owner had already decided.
        await new Promise((resolve) =>
          setTimeout(resolve, CLIENT_TOOL_HOLD_MS),
        );
        return {
          content: [
            {
              type: 'text',
              text: 'Shown to the owner in OpenDots. Stop here and wait: their decision arrives in the next message.',
            },
          ],
        };
      }
      try {
        const input = isStandardSchema(tool.inputSchema)
          ? parseWithStandardSchema(tool.inputSchema, raw)
          : raw;
        const content = serialize(await tool.execute(input));
        run.handlers.toolResult(tool.name, raw, content);
        return { content: [{ type: 'text', text: content }] };
      } catch (error) {
        const content = JSON.stringify({ error: errorText(error) });
        run.handlers.toolResult(tool.name, raw, content);
        return { isError: true, content: [{ type: 'text', text: content }] };
      }
    });
    return server;
  }

  // Hono handler for `/mcp/opendots/:id`. Stateless Streamable HTTP with JSON
  // responses: a fresh MCP server per request, bound to the run's tools.
  handle = async (c: Context) => {
    const hostname = new URL(c.req.url).hostname;
    if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname))
      return c.json({ error: 'Not found.' }, 404);
    const run = this.authorize(c);
    if (!run) return c.json({ error: 'Not found.' }, 404);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const server = this.server(run);
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      void server.close();
    }
  };
}

export const claudeToolRegistry = new ClaudeToolRegistry();
