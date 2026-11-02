import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  type BaseEvent,
  type Message,
  type RunAgentInput,
  EventType,
} from '@ag-ui/core';
import { Observable } from 'rxjs';
import {
  type BridgeTool,
  CLAUDE_MCP_PREFIX,
  CLAUDE_MCP_SERVER_NAME,
  type ClaudeToolRegistry,
} from './claude-code-mcp.js';
import type { ClaudeSessionStore } from './claude-code-sessions.js';

interface ClaudeCodeConfig {
  executable: string;
  model?: string;
  // Stable working directory: Claude Code files sessions by directory, so
  // resuming only works from the same one. It holds no project files.
  workdir: string;
  // Loopback origin of this OpenDots server, for the MCP endpoint.
  mcpOrigin: string;
}

// Only what the CLI needs to find its login and reach the network. OpenDots
// keys (OpenAI, Composio, Slack, computer tokens) never reach the child, and
// ANTHROPIC_API_KEY is left out so calls use the signed-in subscription.
const PASSED_ENV = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
];

export function claudeEnv(base: NodeJS.ProcessEnv = process.env) {
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const value = base[name];
    if (value) env[name] = value;
  }
  env.DISABLE_AUTOUPDATER = '1';
  return env;
}

export function claudeArgs(options: {
  sessionId: string;
  resume: boolean;
  model?: string;
  mcpConfigPath: string;
  systemPrompt: string;
}) {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    // No built-in tools (Bash, Read, Edit, WebFetch...): the CLI runs on the
    // host, so all work goes through the Dot's own OpenDots tools.
    '--tools',
    '',
    // Only the per-run OpenDots server, never the owner's MCP servers.
    '--strict-mcp-config',
    '--mcp-config',
    options.mcpConfigPath,
    '--allowedTools',
    `mcp__${CLAUDE_MCP_SERVER_NAME}`,
    '--permission-mode',
    'dontAsk',
    // None of the owner's CLAUDE.md, hooks, skills, plugins or settings.
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--system-prompt',
    options.systemPrompt,
    // Page context, memories and the time change between turns.
    '--system-prompt-snapshot',
    'off',
    ...(options.model ? ['--model', options.model] : []),
    ...(options.resume
      ? ['--resume', options.sessionId]
      : ['--session-id', options.sessionId]),
  ];
}

const HISTORY_LIMIT = 40_000;

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part: { type?: string; text?: string }) =>
      part?.type === 'text' ? (part.text ?? '') : '[attachment omitted]',
    )
    .join('\n');
}

// The text sent on stdin for one turn. A resumed session already holds the
// earlier turns, so only messages after the last assistant reply are sent.
// A fresh session (first turn, or a thread that started on another provider)
// gets the earlier conversation as context first.
export function turnPrompt(messages: Message[], resumed: boolean): string {
  const visible = messages.filter((message) =>
    ['user', 'assistant', 'tool'].includes(message.role),
  );
  const names = new Map<string, string>();
  let last = -1;
  visible.forEach((message, index) => {
    if (message.role !== 'assistant') return;
    last = index;
    for (const call of message.toolCalls ?? [])
      names.set(call.id, call.function.name);
  });
  const render = (message: Message, labelled: boolean) => {
    if (message.role === 'tool')
      return `Result of ${names.get(message.toolCallId) ?? 'tool'} (call ${message.toolCallId}):\n${contentText(message.content)}`;
    if (message.role === 'assistant') {
      const calls = (message.toolCalls ?? []).map(
        (call) => `[called ${call.function.name}]`,
      );
      return `Assistant: ${[contentText(message.content), ...calls].filter(Boolean).join('\n')}`;
    }
    const text = contentText(message.content);
    return labelled ? `User: ${text}` : text;
  };
  const fresh = visible.slice(last + 1);
  const body = fresh.length
    ? fresh.map((message) => render(message, false)).join('\n\n')
    : 'Continue.';
  if (resumed || last < 0) return body;
  const history = visible
    .slice(0, last + 1)
    .map((message) => render(message, true))
    .join('\n\n')
    .slice(-HISTORY_LIMIT);
  return `Earlier messages in this OpenDots conversation, for context:\n<history>\n${history}\n</history>\n\nNew message:\n${body}`;
}

type StreamJson = {
  type?: string;
  subtype?: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  is_error?: boolean;
  result?: unknown;
  event?: {
    type?: string;
    index?: number;
    message?: { id?: string };
    content_block?: { type?: string; id?: string; name?: string };
    delta?: { type?: string; text?: string; partial_json?: string };
  };
  message?: {
    id?: string;
    content?: Array<{
      type?: string;
      text?: string;
      id?: string;
      name?: string;
      input?: unknown;
      tool_use_id?: string;
      content?: unknown;
    }>;
  };
};

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  return JSON.stringify(value ?? null);
}

function parseArgs(text: string) {
  try {
    return JSON.parse(text || '{}') as unknown;
  } catch {
    return undefined;
  }
}

// Maps Claude Code stream-json lines to AG-UI events. Tool names lose the
// `mcp__opendots__` prefix so the existing tool cards render unchanged.
export class ClaudeStreamMapper {
  // Client tools (review cards) get their result from the owner in the web
  // app, never from the CLI's placeholder reply.
  constructor(private clientTools = new Set<string>()) {}
  private text?: string;
  private current = '';
  private segment = 0;
  private streamed = new Set<string>();
  private open = new Map<number, { id: string; name: string; args: string }>();
  private names = new Map<string, string>();
  private ended: Array<{ id: string; name: string; args: string }> = [];
  private early: Array<{ name: string; input: unknown; content: string }> = [];
  private resulted = new Set<string>();
  readonly endedNames = new Set<string>();

  private startText(events: BaseEvent[]) {
    if (this.text) return;
    this.text = this.segment ? `${this.current}-${this.segment}` : this.current;
    this.segment += 1;
    events.push({
      type: EventType.TEXT_MESSAGE_START,
      messageId: this.text,
      role: 'assistant',
    } as BaseEvent);
  }

  private endText(events: BaseEvent[]) {
    if (!this.text) return;
    events.push({
      type: EventType.TEXT_MESSAGE_END,
      messageId: this.text,
    } as BaseEvent);
    this.text = undefined;
  }

  private startTool(events: BaseEvent[], id: string, fullName: string) {
    this.endText(events);
    const name = fullName.slice(CLAUDE_MCP_PREFIX.length);
    this.names.set(id, name);
    events.push({
      type: EventType.TOOL_CALL_START,
      toolCallId: id,
      toolCallName: name,
      parentMessageId: this.current,
    } as BaseEvent);
    return name;
  }

  private endTool(
    events: BaseEvent[],
    tool: { id: string; name: string; args: string },
  ) {
    events.push({
      type: EventType.TOOL_CALL_END,
      toolCallId: tool.id,
    } as BaseEvent);
    this.endedNames.add(tool.name);
    const early = this.early.findIndex((result) =>
      this.matches(tool, result.name, result.input),
    );
    if (early >= 0) {
      const [result] = this.early.splice(early, 1);
      this.emitResult(events, tool.id, result.content);
    } else this.ended.push(tool);
  }

  private matches(
    tool: { name: string; args: string },
    name: string,
    input: unknown,
  ) {
    if (tool.name !== name) return false;
    const args = parseArgs(tool.args);
    return args === undefined || stable(args) === stable(input);
  }

  private emitResult(events: BaseEvent[], toolCallId: string, content: string) {
    if (this.resulted.has(toolCallId)) return;
    this.resulted.add(toolCallId);
    events.push({
      type: EventType.TOOL_CALL_RESULT,
      messageId: randomUUID(),
      toolCallId,
      content,
      role: 'tool',
    } as BaseEvent);
  }

  // Called by the MCP endpoint with the exact result the tool returned, so
  // UI cards get the full JSON even if the CLI truncates it for the model.
  toolResult(name: string, input: unknown, content: string): BaseEvent[] {
    const events: BaseEvent[] = [];
    const index = this.ended.findIndex((tool) =>
      this.matches(tool, name, input),
    );
    if (index >= 0) {
      const [tool] = this.ended.splice(index, 1);
      this.emitResult(events, tool.id, content);
    } else this.early.push({ name, input, content });
    return events;
  }

  feed(line: StreamJson): BaseEvent[] {
    const events: BaseEvent[] = [];
    if (line.parent_tool_use_id) return events;
    if (line.type === 'stream_event' && line.event) {
      const { event } = line;
      if (event.type === 'message_start') {
        this.current = event.message?.id ?? randomUUID();
        this.streamed.add(this.current);
        this.segment = 0;
      } else if (event.type === 'content_block_start') {
        const block = event.content_block;
        if (block?.type === 'text') this.startText(events);
        else if (
          block?.type === 'tool_use' &&
          block.id &&
          block.name?.startsWith(CLAUDE_MCP_PREFIX)
        ) {
          const name = this.startTool(events, block.id, block.name);
          this.open.set(event.index ?? -1, { id: block.id, name, args: '' });
        }
      } else if (event.type === 'content_block_delta') {
        const delta = event.delta;
        if (delta?.type === 'text_delta' && delta.text) {
          this.startText(events);
          events.push({
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: this.text!,
            delta: delta.text,
          } as BaseEvent);
        } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
          const tool = this.open.get(event.index ?? -1);
          if (tool) {
            tool.args += delta.partial_json;
            events.push({
              type: EventType.TOOL_CALL_ARGS,
              toolCallId: tool.id,
              delta: delta.partial_json,
            } as BaseEvent);
          }
        }
      } else if (event.type === 'content_block_stop') {
        const tool = this.open.get(event.index ?? -1);
        if (tool) {
          this.open.delete(event.index ?? -1);
          this.endTool(events, tool);
        } else this.endText(events);
      } else if (event.type === 'message_stop') this.endText(events);
      return events;
    }
    if (line.type === 'assistant' && line.message) {
      const id = line.message.id ?? randomUUID();
      if (this.streamed.has(id)) return events;
      this.current = id;
      this.segment = 0;
      for (const block of line.message.content ?? []) {
        if (block.type === 'text' && block.text) {
          this.startText(events);
          events.push({
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: this.text!,
            delta: block.text,
          } as BaseEvent);
          this.endText(events);
        } else if (
          block.type === 'tool_use' &&
          block.id &&
          block.name?.startsWith(CLAUDE_MCP_PREFIX)
        ) {
          const name = this.startTool(events, block.id, block.name);
          const args = JSON.stringify(block.input ?? {});
          events.push({
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: block.id,
            delta: args,
          } as BaseEvent);
          this.endTool(events, { id: block.id, name, args });
        }
      }
      return events;
    }
    if (line.type === 'user' && line.message) {
      for (const block of line.message.content ?? []) {
        if (block.type !== 'tool_result' || !block.tool_use_id) continue;
        const name = this.names.get(block.tool_use_id);
        if (!name || this.clientTools.has(name)) continue;
        const index = this.ended.findIndex(
          (tool) => tool.id === block.tool_use_id,
        );
        if (index >= 0) this.ended.splice(index, 1);
        const content = Array.isArray(block.content)
          ? contentText(block.content)
          : typeof block.content === 'string'
            ? block.content
            : JSON.stringify(block.content ?? null);
        this.emitResult(events, block.tool_use_id, content);
      }
    }
    return events;
  }

  // Close anything still open, e.g. when the CLI stopped mid-message.
  close(): BaseEvent[] {
    const events: BaseEvent[] = [];
    this.endText(events);
    for (const tool of this.open.values())
      events.push({
        type: EventType.TOOL_CALL_END,
        toolCallId: tool.id,
      } as BaseEvent);
    this.open.clear();
    return events;
  }
}

function lastLine(text: string) {
  return text.trim().split('\n').pop()?.trim().slice(0, 400) ?? '';
}

function resultError(line: StreamJson, stderr = '') {
  const text = typeof line.result === 'string' ? line.result.trim() : '';
  if (text) return `Claude Code: ${text.slice(0, 400)}`;
  const detail = lastLine(stderr);
  return detail
    ? `Claude Code stopped (${line.subtype ?? 'error'}): ${detail}`
    : `Claude Code stopped (${line.subtype ?? 'error'}).`;
}

const MISSING_SESSION = /no conversation found|session[^.]*not found/i;

// One turn at a time per thread: a resumed session cannot take two writers.
const threadQueues = new Map<string, Promise<unknown>>();

function serialized<T>(threadId: string, work: () => Promise<T>) {
  const previous = threadQueues.get(threadId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  threadQueues.set(threadId, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (threadQueues.get(threadId) === next) threadQueues.delete(threadId);
    });
  return next;
}

type Outcome =
  | { kind: 'finished' }
  | { kind: 'client' }
  | { kind: 'aborted' }
  | { kind: 'error'; message: string; emitted: boolean };

export interface ClaudeTurnOptions {
  input: RunAgentInput;
  dotId: string;
  systemPrompt: string;
  tools: BridgeTool[];
  sessions: ClaudeSessionStore;
  registry: ClaudeToolRegistry;
  config: ClaudeCodeConfig;
  signal: AbortSignal;
  spawnProcess?: typeof spawn;
}

export function runClaudeCode(options: ClaudeTurnOptions) {
  const { input, dotId, sessions, signal } = options;
  return new Observable<BaseEvent>((subscriber) => {
    const emit = (event: BaseEvent) => {
      if (!subscriber.closed) subscriber.next(event);
    };
    emit({
      type: EventType.RUN_STARTED,
      threadId: input.threadId,
      runId: input.runId,
    } as BaseEvent);
    let child: ChildProcess | undefined;
    const stop = () => {
      if (!child || child.exitCode !== null) return;
      child.kill('SIGTERM');
      const target = child;
      setTimeout(() => {
        if (target.exitCode === null) target.kill('SIGKILL');
      }, 3000).unref();
    };
    signal.addEventListener('abort', stop, { once: true });

    const attempt = (existing: string | undefined) =>
      new Promise<Outcome>((resolve) => {
        const resume = !!existing;
        const sessionId = existing ?? randomUUID();
        const mapper = new ClaudeStreamMapper(
          new Set(
            options.tools.filter((tool) => !tool.execute).map((t) => t.name),
          ),
        );
        let emitted = false;
        let client = false;
        let result: StreamJson | undefined;
        let stderr = '';
        const send = (events: BaseEvent[]) => {
          for (const event of events) {
            emitted = true;
            emit(event);
          }
        };
        const run = options.registry.register(options.tools, {
          toolResult: (name, toolInput, content) =>
            send(mapper.toolResult(name, toolInput, content)),
          clientTool: (name) => {
            client = true;
            // Let the CLI's stream catch up so the card's tool call is sent,
            // then end the turn; the owner's decision starts the next one.
            const started = Date.now();
            const wait = setInterval(() => {
              if (mapper.endedNames.has(name) || Date.now() - started > 1500) {
                clearInterval(wait);
                stop();
              }
            }, 25);
          },
        });
        mkdirSync(options.config.workdir, { recursive: true, mode: 0o700 });
        const mcpConfigPath = join(
          options.config.workdir,
          `.mcp-${run.id}.json`,
        );
        writeFileSync(
          mcpConfigPath,
          JSON.stringify({
            mcpServers: {
              [CLAUDE_MCP_SERVER_NAME]: {
                type: 'http',
                url: `${options.config.mcpOrigin}/mcp/opendots/${run.id}`,
                headers: { Authorization: `Bearer ${run.token}` },
              },
            },
          }),
          { mode: 0o600 },
        );
        const cleanup = () => {
          run.dispose();
          rmSync(mcpConfigPath, { force: true });
        };
        try {
          child = (options.spawnProcess ?? spawn)(
            options.config.executable,
            claudeArgs({
              sessionId,
              resume,
              model: options.config.model,
              mcpConfigPath,
              systemPrompt: options.systemPrompt,
            }),
            {
              cwd: options.config.workdir,
              env: claudeEnv(),
              stdio: ['pipe', 'pipe', 'pipe'],
            },
          );
        } catch (error) {
          cleanup();
          resolve({
            kind: 'error',
            emitted: false,
            message: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        const proc = child;
        proc.stdin?.on('error', () => undefined);
        proc.stdin?.end(turnPrompt(input.messages, resume));
        proc.stderr?.on('data', (chunk: Buffer) => {
          stderr = (stderr + chunk.toString()).slice(-4000);
        });
        const lines = createInterface({ input: proc.stdout! });
        lines.on('line', (raw) => {
          if (!raw.trim()) return;
          let line: StreamJson;
          try {
            line = JSON.parse(raw) as StreamJson;
          } catch {
            return;
          }
          if (
            line.type === 'system' &&
            line.subtype === 'init' &&
            line.session_id
          )
            sessions.set(input.threadId, dotId, line.session_id);
          if (line.type === 'result') {
            result = line;
            if (line.session_id && !line.is_error)
              sessions.set(input.threadId, dotId, line.session_id);
            return;
          }
          send(mapper.feed(line));
        });
        let settled = false;
        const finish = (outcome: Outcome) => {
          if (settled) return;
          settled = true;
          cleanup();
          send(mapper.close());
          resolve(outcome);
        };
        proc.on('error', (error: NodeJS.ErrnoException) =>
          finish({
            kind: 'error',
            emitted,
            message:
              error.code === 'ENOENT'
                ? `Claude Code CLI not found at "${options.config.executable}". Install it and run \`claude login\`, or set CLAUDE_CODE_PATH.`
                : error.message,
          }),
        );
        // `close` fires after stdout and stderr are drained.
        proc.on('close', (code, exitSignal) => {
          if (signal.aborted) return finish({ kind: 'aborted' });
          if (client) return finish({ kind: 'client' });
          if (result && !result.is_error && result.subtype === 'success')
            return finish({ kind: 'finished' });
          finish({
            kind: 'error',
            emitted,
            message: result
              ? resultError(result, stderr)
              : `Claude Code exited (${code ?? exitSignal}). ${lastLine(stderr)}`.trim(),
          });
        });
      });

    void serialized(input.threadId, async () => {
      if (signal.aborted) return { kind: 'aborted' } as Outcome;
      const existing = sessions.get(input.threadId, dotId);
      let outcome = await attempt(existing);
      // A stored session that no longer exists (deleted transcripts, another
      // machine) fails before any output: start fresh with the history.
      if (
        existing &&
        outcome.kind === 'error' &&
        !outcome.emitted &&
        MISSING_SESSION.test(outcome.message)
      ) {
        sessions.delete(input.threadId);
        outcome = await attempt(undefined);
      }
      return outcome;
    }).then(
      (outcome) => {
        signal.removeEventListener('abort', stop);
        if (outcome.kind === 'error')
          emit({
            type: EventType.RUN_ERROR,
            message: outcome.message,
          } as BaseEvent);
        else if (outcome.kind !== 'aborted')
          emit({
            type: EventType.RUN_FINISHED,
            threadId: input.threadId,
            runId: input.runId,
          } as BaseEvent);
        subscriber.complete();
      },
      (error: unknown) => subscriber.error(error),
    );
    return () => {
      signal.removeEventListener('abort', stop);
      stop();
    };
  });
}
