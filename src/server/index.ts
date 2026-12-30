import { webSearchProvider } from './parallel.js';
import { createShutdown } from './shutdown.js';
import { reportChannelFailure, safeFailure } from './slack-channel.js';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Store } from './store.js';
import { Runner } from './runner.js';
import { createApp } from './app.js';
import { claudeToolRegistry } from './claude-code-mcp.js';
import { dirname, resolve } from 'node:path';
import { resolveAppOrigins } from './app-origin.js';
import {
  whatsappStatus,
  whatsappStatusConfigFromEnv,
} from './whatsapp-status.js';
import { WhatsAppBridge, whatsappStoreDir } from './whatsapp-bridge.js';
import { bridgeSender } from './messenger-routes.js';
import { MessengerWatchers } from './messenger-watchers.js';
import { cachedCatalog, runClaude } from './claude-catalog.js';
import { WorkspaceStore } from './workspace.js';
import { Platform } from './platform.js';
import {
  agentRunTimeoutMsFromEnv,
  intelligenceApiKeyFromEnv,
  modelProviderFromEnv,
  intelligenceWsUrlFromEnv,
  type PlatformConfig,
} from './platform-config.js';
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4310);
const ownerToken = process.env.OWNER_TOKEN;
if (
  !['127.0.0.1', '::1', 'localhost'].includes(host) &&
  (!ownerToken || ownerToken.length < 24)
)
  throw new Error(
    'External binding requires an OWNER_TOKEN of at least 24 characters.',
  );
const database = process.env.DATABASE_PATH ?? 'data/opendots.sqlite';
const store = new Store(database);
const workspace = new WorkspaceStore(
  database,
  process.env.OWNER_ID ?? 'opendots-owner',
);
const config: PlatformConfig = {
  intelligenceKey: intelligenceApiKeyFromEnv(process.env),
  intelligenceApiUrl: process.env.INTELLIGENCE_API_URL || undefined,
  intelligenceWsUrl: intelligenceWsUrlFromEnv(process.env),
  apiKey: process.env.OPENAI_API_KEY,
  model: process.env.OPENAI_MODEL,
  baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
  modelProvider: modelProviderFromEnv(process.env),
  claudeCode: {
    executable: process.env.CLAUDE_CODE_PATH || 'claude',
    model: process.env.CLAUDE_CODE_MODEL || undefined,
    workdir: resolve(
      process.env.CLAUDE_CODE_WORKDIR ||
        `${database === ':memory:' ? 'data' : dirname(database)}/claude-code`,
    ),
    sessionsPath: database,
  },
  agentRunTimeoutMs: agentRunTimeoutMsFromEnv(process.env),
  webSearchProvider: webSearchProvider(process.env.WEB_SEARCH_PROVIDER),
  parallelApiKey: process.env.PARALLEL_API_KEY,
  browserUrl: process.env.BROWSER_URL,
  browserSecret: process.env.BROWSER_SECRET,
  composioApiKey: process.env.COMPOSIO_API_KEY || undefined,
  computerSupervisorUrl: process.env.COMPUTER_SUPERVISOR_URL,
  computerSupervisorToken: process.env.COMPUTER_SUPERVISOR_TOKEN,
  computerToken: process.env.COMPUTER_TOKEN,
  computerNamespace: process.env.COMPUTER_NAMESPACE,
  voiceKey: process.env.VOICE_API_KEY,
  voiceModel: process.env.VOICE_MODEL,
  voiceName: process.env.VOICE_NAME ?? 'marin',
  slackChannel: process.env.SLACK_CHANNEL_NAME,
  slackTeam: process.env.SLACK_TEAM_ID,
  slackUsers: (process.env.SLACK_USER_IDS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
  slackDotId: process.env.SLACK_DOT_ID || undefined,
  runtimeUrl: `http://${host === '::1' ? '[::1]' : '127.0.0.1'}:${port}/api/copilotkit`,
  ownerToken,
};
const platform = new Platform(store, workspace, config);
const researchConfig = {
  mode: 'live' as const,
  apiKey: config.apiKey,
  model: config.model,
  baseUrl: config.baseUrl,
  webSearchProvider: config.webSearchProvider,
  parallelApiKey: config.parallelApiKey,
  browserUrl: config.browserUrl,
  browserSecret: config.browserSecret,
};
const runner = new Runner(
  store,
  researchConfig,
  async (claim, _memories, signal, progress) => {
    const threadId = workspace.taskThread(claim.id);
    if (!threadId)
      throw new Error(
        'This legacy task has no Intelligence conversation. Create a new scheduled task from a conversation.',
      );
    progress('Running this task in its Intelligence conversation.');
    const text = await platform.turn(threadId, claim.prompt, signal, {
      opendotsSource: 'scheduled_task',
    });
    return { text, sources: [], sample: false };
  },
  config.agentRunTimeoutMs,
);
const wsOrigin = new URL(
  config.intelligenceWsUrl ?? 'wss://realtime.intelligence.copilotkit.ai',
).origin;
const bridgeStoreDir = whatsappStoreDir(process.env, database);
const bridge = new WhatsAppBridge({
  sourceDir: resolve('whatsapp-bridge'),
  dataDir: resolve(
    database === ':memory:' ? 'data' : dirname(database),
    'whatsapp',
  ),
  storeDir: bridgeStoreDir,
});
// The WhatsApp and Teams draft watchers, run from the Messenger page's
// settings; see docs/WHATSAPP.md and docs/TEAMS.md.
const watchers = new MessengerWatchers({
  workspace,
  assistant: platform,
  report: (operation, error) =>
    reportChannelFailure(operation, [safeFailure(error)]),
  env: process.env,
  storeDir: bridgeStoreDir,
  stateDir: database === ':memory:' ? 'data' : dirname(database),
});
// For the Connection tab: whether drafting is on, and the chats by name.
const draftingNow = () => {
  const { whatsapp } = watchers.settings();
  const known = watchers.chats();
  return {
    enabled: whatsapp.enabled,
    chats: whatsapp.chats.map(
      (jid) => known.find((chat) => chat.jid === jid)?.name ?? jid,
    ),
  };
};
const app = createApp({
  store,
  runner,
  config: researchConfig,
  ownerToken,
  origin: resolveAppOrigins(process.env.APP_ORIGIN, process.env.NODE_ENV),
  platform,
  whatsapp: {
    status: () =>
      whatsappStatus(
        whatsappStatusConfigFromEnv(process.env, bridgeStoreDir, draftingNow()),
        fetch,
        bridge.info(),
      ),
    start: () => bridge.start(),
    stop: () => bridge.stop(),
  },
  messenger: {
    dotId: () => watchers.settings().dotId,
    chats: () => watchers.settings().whatsapp.chats,
    sendWhatsApp: bridgeSender(
      whatsappStatusConfigFromEnv(process.env, bridgeStoreDir).bridgeUrl,
    ),
    setup: () => watchers.setup(),
    save: (settings) => watchers.save(settings),
  },
  claudeCatalog: cachedCatalog(
    runClaude(config.claudeCode?.executable ?? 'claude'),
  ),
});
app.use('*', async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ${wsOrigin}; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
  );
  await next();
});
// Loopback MCP endpoint for Claude Code turns (MODEL_PROVIDER=claude-code).
// Each run's tools are reachable only with that run's id and bearer token.
app.all('/mcp/opendots/:id', claudeToolRegistry.handle);
app.get('/api/*', (c) => c.json({ error: 'Not found.' }, 404));
app.use('/*', serveStatic({ root: './dist/client' }));
app.get('*', serveStatic({ path: './dist/client/index.html' }));
const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  console.log(`OpenDots template listening on http://${host}:${info.port}`);
  runner.start();
  const started = platform.start();
  void started.catch((error) =>
    reportChannelFailure(
      'Slack Channels activation failed; check setup status',
      [safeFailure(error)],
    ),
  );
  // Watch only once the runtime is ready to run the drafting turns. The
  // failure text is this app's own (what to enable), never a provider's.
  const watch = (name: string, start?: () => void) => {
    if (start)
      void started.then(() => {
        try {
          start();
        } catch (error) {
          reportChannelFailure(`${name} is not being watched`, [
            error instanceof Error ? error.message : 'unknown error',
          ]);
        }
      });
  };
  if (process.env.WHATSAPP_BRIDGE_AUTOSTART === 'on') void bridge.start();
  watch('Messenger', () => watchers.start());
});
const shutdown = createShutdown({
  stopRunner: () => runner.stop(),
  stopPlatform: async () => {
    watchers.stop();
    bridge.stop();
    await platform.stop();
  },
  closeServer: () =>
    new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    ),
  exit: (code) => process.exit(code),
  report: (operation, error) =>
    reportChannelFailure(operation, [safeFailure(error)]),
});
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
