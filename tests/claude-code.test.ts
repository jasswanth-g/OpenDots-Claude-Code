import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { expect, it } from 'vitest';
import { z } from 'zod';
import type { BaseEvent, Message, RunAgentInput } from '@ag-ui/core';
import {
  ClaudeStreamMapper,
  claudeArgs,
  claudeEnv,
  runClaudeCode,
  turnPrompt,
} from '../src/server/claude-code-agent.js';
import {
  ClaudeToolRegistry,
  bridgeTool,
} from '../src/server/claude-code-mcp.js';
import { ClaudeSessionStore } from '../src/server/claude-code-sessions.js';
import {
  modelProviderFromEnv,
  setupStatus,
} from '../src/server/platform-config.js';

const user = (id: string, content: string): Message =>
  ({ id, role: 'user', content }) as Message;
const assistant = (id: string, content: string, calls: string[] = []) =>
  ({
    id,
    role: 'assistant',
    content,
    toolCalls: calls.map((call) => ({
      id: `${call}-id`,
      type: 'function',
      function: { name: call, arguments: '{}' },
    })),
  }) as Message;

it('reads MODEL_PROVIDER and drops OpenAI requirements for Claude Code', () => {
  expect(modelProviderFromEnv({})).toBe('openai');
  expect(modelProviderFromEnv({ MODEL_PROVIDER: 'claude-code' })).toBe(
    'claude-code',
  );
  expect(() => modelProviderFromEnv({ MODEL_PROVIDER: 'gemini' })).toThrow();
  const status = setupStatus({
    intelligenceKey: 'key',
    baseUrl: 'https://api.openai.com/v1',
    voiceName: 'marin',
    slackUsers: [],
    runtimeUrl: 'http://127.0.0.1:4310/api/copilotkit',
    modelProvider: 'claude-code',
  });
  expect(status.missing).toEqual([]);
  expect(status.model).toBe(true);
  expect(status.modelChoices).toEqual(['fable', 'opus', 'sonnet', 'haiku']);
});

it('isolates the CLI: no built-in tools, only the per-run MCP server, no owner settings', () => {
  const args = claudeArgs({
    sessionId: 'session',
    resume: true,
    mcpConfigPath: '/tmp/mcp.json',
    systemPrompt: 'prompt',
  });
  expect(args[args.indexOf('--tools') + 1]).toBe('');
  expect(args).toContain('--strict-mcp-config');
  expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
  expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__opendots');
  expect(args.slice(-2)).toEqual(['--resume', 'session']);
  // Safe mode also disables --mcp-config servers, so it must stay off.
  expect(args).not.toContain('--safe-mode');
  const env = claudeEnv({
    PATH: '/bin',
    HOME: '/home/owner',
    OPENAI_API_KEY: 'secret',
    ANTHROPIC_API_KEY: 'secret',
    COMPOSIO_API_KEY: 'secret',
  });
  expect(env).toMatchObject({ PATH: '/bin', HOME: '/home/owner' });
  expect(env).not.toHaveProperty('OPENAI_API_KEY');
  expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
  expect(env).not.toHaveProperty('COMPOSIO_API_KEY');
  expect(env).not.toHaveProperty('CLAUDE_CODE_SAFE_MODE');
});

it('sends only new messages to a resumed session and the history to a fresh one', () => {
  const messages = [
    user('u1', 'Find the launch notes.'),
    assistant('a1', 'Here they are.', ['review_space_page']),
    {
      id: 't1',
      role: 'tool',
      toolCallId: 'review_space_page-id',
      content: '{"status":"approved"}',
    } as Message,
    user('u2', 'Thanks, now summarise them.'),
  ];
  const resumed = turnPrompt(messages, true);
  expect(resumed).not.toContain('Find the launch notes.');
  expect(resumed).toContain(
    'Result of review_space_page (call review_space_page-id):\n{"status":"approved"}',
  );
  expect(resumed).toContain('Thanks, now summarise them.');
  const fresh = turnPrompt(messages, false);
  expect(fresh).toContain('<history>');
  expect(fresh).toContain('User: Find the launch notes.');
  expect(fresh).toContain('[called review_space_page]');
  expect(turnPrompt([user('u1', 'Hello')], false)).toBe('Hello');
});

it('keys sessions by thread and never reuses one across Dots', () => {
  const sessions = new ClaudeSessionStore(':memory:');
  sessions.set('thread-a', 'dot-1', 'session-a');
  sessions.set('thread-b', 'dot-1', 'session-b');
  expect(sessions.get('thread-a', 'dot-1')).toBe('session-a');
  expect(sessions.get('thread-b', 'dot-1')).toBe('session-b');
  expect(sessions.get('thread-a', 'dot-2')).toBeUndefined();
  sessions.delete('thread-a');
  expect(sessions.get('thread-a', 'dot-1')).toBeUndefined();
});

const stream = (event: object) => ({ type: 'stream_event', event });

it('maps Claude stream events to AG-UI and strips the MCP prefix', () => {
  const mapper = new ClaudeStreamMapper(new Set(['review_space_page']));
  const events = [
    stream({ type: 'message_start', message: { id: 'msg_1' } }),
    stream({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text' },
    }),
    stream({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'Searching.' },
    }),
    stream({ type: 'content_block_stop', index: 0 }),
    stream({
      type: 'content_block_start',
      index: 1,
      content_block: {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'mcp__opendots__search_web',
      },
    }),
    stream({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: '{"objective":"x"}' },
    }),
    stream({ type: 'content_block_stop', index: 1 }),
    stream({
      type: 'content_block_start',
      index: 2,
      content_block: {
        type: 'tool_use',
        id: 'toolu_2',
        name: 'mcp__opendots__review_space_page',
      },
    }),
    stream({ type: 'content_block_stop', index: 2 }),
    stream({ type: 'message_stop' }),
    {
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'truncated' },
          {
            type: 'tool_result',
            tool_use_id: 'toolu_2',
            content: 'placeholder',
          },
        ],
      },
    },
  ].flatMap((line) => mapper.feed(line));
  // The MCP endpoint's full result wins over the CLI's copy.
  const full = mapper.toolResult(
    'search_web',
    { objective: 'x' },
    '{"sources":[]}',
  );
  const all = [...events, ...full] as Array<
    BaseEvent & Record<string, unknown>
  >;
  expect(all.map((event) => event.type)).toEqual([
    'TEXT_MESSAGE_START',
    'TEXT_MESSAGE_CONTENT',
    'TEXT_MESSAGE_END',
    'TOOL_CALL_START',
    'TOOL_CALL_ARGS',
    'TOOL_CALL_END',
    'TOOL_CALL_START',
    'TOOL_CALL_END',
    'TOOL_CALL_RESULT',
  ]);
  expect(all[3]).toMatchObject({
    toolCallName: 'search_web',
    parentMessageId: 'msg_1',
  });
  expect(all[6]).toMatchObject({ toolCallName: 'review_space_page' });
  // The review card's result comes from the owner, not the CLI placeholder.
  expect(all.filter((event) => event.type === 'TOOL_CALL_RESULT')).toEqual([
    expect.objectContaining({ toolCallId: 'toolu_1', content: 'truncated' }),
  ]);
});

it('matches an MCP result that arrives before the CLI reports the tool call', () => {
  const mapper = new ClaudeStreamMapper();
  expect(mapper.toolResult('list_space_pages', {}, '[]')).toEqual([]);
  const events = mapper.feed({
    type: 'assistant',
    message: {
      id: 'msg_2',
      content: [
        {
          type: 'tool_use',
          id: 'toolu_3',
          name: 'mcp__opendots__list_space_pages',
          input: {},
        },
      ],
    },
  });
  expect(events.at(-1)).toMatchObject({
    type: 'TOOL_CALL_RESULT',
    toolCallId: 'toolu_3',
    content: '[]',
  });
});

const rpc = (method: string, params: object = {}) =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

it('serves only the run’s tools, on loopback, with the run token', async () => {
  const registry = new ClaudeToolRegistry();
  const app = new Hono();
  app.all('/mcp/opendots/:id', registry.handle);
  const results: string[] = [];
  const run = registry.register(
    [
      bridgeTool({
        name: 'echo',
        description: 'Echo text.',
        parameters: z.object({ text: z.string() }),
        execute: async ({ text }: { text: string }) => ({ text }),
      }),
    ],
    {
      toolResult: (_name, _input, content) => results.push(content),
      clientTool: () => undefined,
    },
  );
  const call = (body: string, token = run.token, host = '127.0.0.1') =>
    app.request(`http://${host}/mcp/opendots/${run.id}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body,
    });
  expect((await call(rpc('tools/list'), 'wrong')).status).toBe(404);
  expect((await call(rpc('tools/list'), run.token, 'example.com')).status).toBe(
    404,
  );
  const list = await (await call(rpc('tools/list'))).json();
  expect(list.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
    'echo',
  ]);
  expect(list.result.tools[0].inputSchema).toMatchObject({
    type: 'object',
    properties: { text: { type: 'string' } },
  });
  const ok = await (
    await call(rpc('tools/call', { name: 'echo', arguments: { text: 'hi' } }))
  ).json();
  expect(ok.result.content[0].text).toBe('{"text":"hi"}');
  const invalid = await (
    await call(rpc('tools/call', { name: 'echo', arguments: { text: 1 } }))
  ).json();
  expect(invalid.result.isError).toBe(true);
  const missing = await (
    await call(rpc('tools/call', { name: 'shell', arguments: {} }))
  ).json();
  expect(missing.result.isError).toBe(true);
  expect(results).toHaveLength(2);
  run.dispose();
  expect((await call(rpc('tools/list'))).status).toBe(404);
});

type FakeRun = { args: string[]; stdin: string };

function fakeSpawn(scripts: Array<{ lines: object[]; stderr?: string }>) {
  const runs: FakeRun[] = [];
  const spawn = ((_command: string, args: string[]) => {
    const script = scripts[runs.length];
    const record: FakeRun = { args, stdin: '' };
    runs.push(record);
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdin.on('data', (chunk) => (record.stdin += chunk.toString()));
    Object.assign(child, {
      stdin,
      stdout,
      stderr,
      exitCode: null,
      signalCode: null,
      kill: () => true,
    });
    setImmediate(() => {
      for (const line of script.lines)
        stdout.write(`${JSON.stringify(line)}\n`);
      if (script.stderr) stderr.write(script.stderr);
      stdout.end();
      stderr.end();
      setImmediate(() => {
        child.exitCode = 0;
        child.emit('close', 0, null);
      });
    });
    return child;
  }) as unknown as typeof import('node:child_process').spawn;
  return { spawn, runs };
}

async function turn(
  sessions: ClaudeSessionStore,
  spawn: typeof import('node:child_process').spawn,
  messages: Message[],
) {
  const events: Array<BaseEvent & Record<string, unknown>> = [];
  await new Promise<void>((resolve, reject) =>
    runClaudeCode({
      input: {
        threadId: 'thread-1',
        runId: 'run-1',
        messages,
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      } as RunAgentInput,
      dotId: 'dot-1',
      systemPrompt: 'You are Scout.',
      tools: [],
      sessions,
      registry: new ClaudeToolRegistry(),
      config: {
        executable: 'claude',
        workdir: mkdtempSync(join(tmpdir(), 'opendots-claude-')),
        mcpOrigin: 'http://127.0.0.1:4310',
      },
      signal: new AbortController().signal,
      spawnProcess: spawn,
    }).subscribe({
      next: (event) =>
        events.push(event as BaseEvent & Record<string, unknown>),
      complete: resolve,
      error: reject,
    }),
  );
  return events;
}

const reply = (session: string, text: string) => [
  { type: 'system', subtype: 'init', session_id: session },
  {
    type: 'assistant',
    message: { id: `msg-${session}`, content: [{ type: 'text', text }] },
  },
  { type: 'result', subtype: 'success', is_error: false, session_id: session },
];

it('starts a session per thread, then resumes it with only the new message', async () => {
  const sessions = new ClaudeSessionStore(':memory:');
  const { spawn, runs } = fakeSpawn([
    { lines: reply('session-1', 'Hi!') },
    { lines: reply('session-1', 'Again.') },
  ]);
  const first = await turn(sessions, spawn, [user('u1', 'Hello')]);
  expect(first.map((event) => event.type)).toEqual([
    'RUN_STARTED',
    'TEXT_MESSAGE_START',
    'TEXT_MESSAGE_CONTENT',
    'TEXT_MESSAGE_END',
    'RUN_FINISHED',
  ]);
  expect(runs[0].args).toContain('--session-id');
  expect(sessions.get('thread-1', 'dot-1')).toBe('session-1');
  await turn(sessions, spawn, [
    user('u1', 'Hello'),
    assistant('a1', 'Hi!'),
    user('u2', 'One more'),
  ]);
  expect(runs[1].args.slice(-2)).toEqual(['--resume', 'session-1']);
  expect(runs[1].stdin).toBe('One more');
});

it('starts over with the history when the stored session is gone', async () => {
  const sessions = new ClaudeSessionStore(':memory:');
  sessions.set('thread-1', 'dot-1', 'lost-session');
  const { spawn, runs } = fakeSpawn([
    {
      lines: [
        { type: 'result', subtype: 'error_during_execution', is_error: true },
      ],
      stderr: 'No conversation found with session ID: lost-session\n',
    },
    { lines: reply('session-2', 'Back.') },
  ]);
  const events = await turn(sessions, spawn, [
    user('u1', 'Hello'),
    assistant('a1', 'Hi!'),
    user('u2', 'Still there?'),
  ]);
  expect(events.at(-1)?.type).toBe('RUN_FINISHED');
  expect(runs[1].args).toContain('--session-id');
  expect(runs[1].stdin).toContain('<history>');
  expect(sessions.get('thread-1', 'dot-1')).toBe('session-2');
});

it('reports a CLI failure as a run error without retrying unrelated errors', async () => {
  const sessions = new ClaudeSessionStore(':memory:');
  sessions.set('thread-1', 'dot-1', 'session-1');
  const { spawn, runs } = fakeSpawn([
    {
      lines: [
        {
          type: 'result',
          subtype: 'success',
          is_error: true,
          result: 'Claude usage limit reached.',
        },
      ],
    },
  ]);
  const events = await turn(sessions, spawn, [user('u1', 'Hello')]);
  expect(runs).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({
    type: 'RUN_ERROR',
    message: 'Claude Code: Claude usage limit reached.',
  });
  expect(sessions.get('thread-1', 'dot-1')).toBe('session-1');
});

it('files a session transcript where Claude Code keeps it', async () => {
  const { claudeTranscriptPath } =
    await import('../src/server/claude-code-sessions.js');
  expect(
    claudeTranscriptPath('/srv/open.dots/data/claude-code', 'abc', {
      CLAUDE_CONFIG_DIR: '/cfg',
    }),
  ).toBe('/cfg/projects/-srv-open-dots-data-claude-code/abc.jsonl');
});
