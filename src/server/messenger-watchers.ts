import { join } from 'node:path';
import type {
  MessengerChat,
  MessengerSettings,
  MessengerSetup,
} from '../shared/messenger-types.js';
import type { Banner } from './drafting.js';
import type { Platform } from './platform.js';
import {
  TeamsNotifications,
  macNotifications,
  type NotificationSource,
} from './teams-notifications.js';
import {
  WhatsAppMessages,
  bridgeChats,
  bridgeMessages,
  type MessageSource,
} from './whatsapp-messages.js';
import type { WorkspaceStore } from './workspace.js';

// Runs the WhatsApp and Teams watchers from what the owner chose on the
// Messenger page: which Dot drafts, and for whom. A saved change applies at
// once, with no restart. The WHATSAPP_* and TEAMS_DOT_ID variables only give
// the first values, until the owner saves a choice.

const RETRY_MS = 30_000;

export interface WatcherOptions {
  workspace: WorkspaceStore;
  assistant: Pick<Platform, 'createConversation' | 'turn'>;
  report: (operation: string, error: unknown) => void;
  env: NodeJS.ProcessEnv;
  // The bridge's store folder, and where the watchers keep their place.
  storeDir: string;
  stateDir: string;
  messages?: (storeDir: string) => MessageSource;
  notifications?: () => NotificationSource;
  chats?: (storeDir: string) => MessengerChat[];
  banner?: Banner;
}

const list = (value?: string) =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
const unique = (items: string[]) => [
  ...new Set(items.map((item) => item.trim()).filter(Boolean)),
];
const reason = (error: unknown) =>
  error instanceof Error ? error.message : 'It could not be started.';

export class MessengerWatchers {
  private whatsapp?: WhatsAppMessages;
  private teams?: TeamsNotifications;
  private problems: MessengerSetup['problems'] = {};
  private retry?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private options: WatcherOptions) {}

  chats(): MessengerChat[] {
    return (this.options.chats ?? bridgeChats)(this.options.storeDir);
  }

  settings(): MessengerSettings {
    const saved = this.options.workspace.messengerSettings();
    if (saved) return saved;
    const { env, workspace } = this.options;
    const known = this.chats();
    // An old list may hold chat names; the page works with chat ids.
    const chats = list(env.WHATSAPP_CHATS).map(
      (entry) =>
        known.find((chat) => chat.name.toLowerCase() === entry.toLowerCase())
          ?.jid ?? entry,
    );
    return {
      dotId:
        env.WHATSAPP_DOT_ID ||
        env.TEAMS_DOT_ID ||
        workspace.dots().find((dot) => /^messenger$/i.test(dot.name.trim()))
          ?.id ||
        '',
      whatsapp: {
        enabled: !!env.WHATSAPP_DOT_ID && chats.length > 0,
        chats,
        groups: env.WHATSAPP_GROUPS === 'off' ? 'off' : 'mentioned',
      },
      teams: { enabled: !!env.TEAMS_DOT_ID, people: [] },
    };
  }

  setup(): MessengerSetup {
    return {
      settings: this.settings(),
      chats: this.chats(),
      problems: this.problems,
    };
  }

  // Throws, in plain words, when the choice cannot work.
  save(next: MessengerSettings): MessengerSetup {
    const settings: MessengerSettings = {
      dotId: next.dotId,
      whatsapp: { ...next.whatsapp, chats: unique(next.whatsapp.chats) },
      teams: { ...next.teams, people: unique(next.teams.people) },
    };
    const on = settings.whatsapp.enabled || settings.teams.enabled;
    if (settings.dotId && !this.dot(settings.dotId))
      throw new Error('That Dot no longer exists. Choose another one.');
    if (on && !settings.dotId)
      throw new Error('Choose the Dot that writes the drafts.');
    if (settings.whatsapp.enabled && !settings.whatsapp.chats.length)
      throw new Error('Pick at least one WhatsApp chat to draft for.');
    this.options.workspace.saveMessengerSettings(settings);
    if (this.running) this.apply();
    return this.setup();
  }

  // Call once the runtime can run drafting turns.
  start() {
    this.running = true;
    this.apply();
    // A watcher that could not start (no store yet, no disk access) is tried
    // again, so it comes up by itself once the cause is gone.
    this.retry = setInterval(() => {
      if (this.problems.whatsapp) this.applyWhatsApp(this.settings());
      if (this.problems.teams) this.applyTeams(this.settings());
    }, RETRY_MS);
  }

  stop() {
    this.running = false;
    clearInterval(this.retry);
    this.whatsapp?.stop();
    this.teams?.stop();
    this.whatsapp = this.teams = undefined;
  }

  private dot(id: string) {
    return this.options.workspace.dots().some((dot) => dot.id === id);
  }

  private notify(name: 'WHATSAPP_NOTIFY' | 'TEAMS_NOTIFY') {
    const value = this.options.env[name];
    return value ? value === 'macos' : process.platform === 'darwin';
  }

  private apply() {
    const settings = this.settings();
    this.applyWhatsApp(settings);
    this.applyTeams(settings);
  }

  private applyWhatsApp(settings: MessengerSettings) {
    const { workspace, assistant, report, storeDir, stateDir } = this.options;
    this.whatsapp?.stop();
    this.whatsapp = undefined;
    delete this.problems.whatsapp;
    if (!settings.whatsapp.enabled) return;
    try {
      if (!this.dot(settings.dotId))
        throw new Error('Choose the Dot that writes the drafts.');
      if (!settings.whatsapp.chats.length)
        throw new Error('Pick at least one WhatsApp chat to draft for.');
      const watcher = new WhatsAppMessages(
        {
          dotId: settings.dotId,
          storeDir,
          chats: settings.whatsapp.chats,
          groups: settings.whatsapp.groups,
          stateFile: join(stateDir, 'whatsapp-messages.json'),
          notify: this.notify('WHATSAPP_NOTIFY'),
        },
        (this.options.messages ?? bridgeMessages)(storeDir),
        workspace,
        assistant,
        report,
        this.options.banner,
      );
      watcher.start();
      this.whatsapp = watcher;
    } catch (error) {
      this.problems.whatsapp = /messages\.db/.test(reason(error))
        ? 'WhatsApp has not stored any message yet. Start it on the Connection tab and link your phone; drafting begins by itself.'
        : reason(error);
    }
  }

  private applyTeams(settings: MessengerSettings) {
    const { workspace, assistant, report, stateDir } = this.options;
    this.teams?.stop();
    this.teams = undefined;
    delete this.problems.teams;
    if (!settings.teams.enabled) return;
    try {
      if (!this.dot(settings.dotId))
        throw new Error('Choose the Dot that writes the drafts.');
      const watcher = new TeamsNotifications(
        {
          dotId: settings.dotId,
          people: settings.teams.people,
          stateFile: join(stateDir, 'teams-notifications.json'),
          notify: this.notify('TEAMS_NOTIFY'),
        },
        (this.options.notifications ?? macNotifications)(),
        workspace,
        assistant,
        report,
        this.options.banner,
      );
      watcher.start();
      this.teams = watcher;
    } catch (error) {
      this.problems.teams = reason(error);
    }
  }
}
