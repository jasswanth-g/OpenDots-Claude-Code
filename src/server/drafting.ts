import { execFile } from 'node:child_process';
import { DEFAULT_AGENT_RUN_TIMEOUT_MS } from './platform-config.js';
import type { Platform } from './platform.js';
import type { WorkspaceStore } from './workspace.js';

// Shared by the Teams and WhatsApp watchers: a burst of messages from one
// chat is collected, the Messenger Dot is asked for a draft in that chat's own
// conversation, and a banner says when a draft is ready. Nothing is sent.

type Assistant = Pick<Platform, 'createConversation' | 'turn'>;
type Workspace = Pick<
  WorkspaceStore,
  'requireThread' | 'chatThread' | 'bindChatThread'
>;
export type Banner = (title: string, text: string) => void;

const macBanner: Banner = (title, text) => {
  // Arguments, not script text, so a sender's name cannot become a command.
  execFile(
    'osascript',
    [
      '-e',
      'on run argv',
      '-e',
      'display notification (item 2 of argv) with title (item 1 of argv)',
      '-e',
      'end run',
      title,
      text,
    ],
    () => {},
  );
};

export interface DrafterOptions<T> {
  dotId: string;
  // Metadata tag for the turn, and the words in the conversation title and banner.
  source: 'teams_message' | 'whatsapp_message';
  app: 'Teams' | 'WhatsApp';
  banner: boolean;
  debounceMs: number;
  // The prompt for one burst; it runs when the burst settles.
  prompt: (label: string, batch: T[]) => string;
}

export class Drafter<T> {
  private queue: Promise<void> = Promise.resolve();
  private pending = new Map<
    string,
    { batch: T[]; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(
    private options: DrafterOptions<T>,
    private workspace: Workspace,
    private assistant: Assistant,
    private report: (operation: string, error: unknown) => void,
    private banner: Banner = macBanner,
  ) {}

  add(key: string, label: string, item: T) {
    const entry = this.pending.get(key) ?? { batch: [], timer: undefined! };
    clearTimeout(entry.timer);
    entry.batch.push(item);
    entry.timer = setTimeout(() => {
      this.pending.delete(key);
      this.queue = this.queue
        .then(() => this.draft(key, label, entry.batch))
        .catch((error) =>
          this.report(`${this.options.app} draft failed`, error),
        );
    }, this.options.debounceMs);
    this.pending.set(key, entry);
  }

  // The owner answered in that chat themselves, so a draft is moot.
  cancel(key: string) {
    const entry = this.pending.get(key);
    if (entry) clearTimeout(entry.timer);
    this.pending.delete(key);
  }

  stop() {
    for (const entry of this.pending.values()) clearTimeout(entry.timer);
    this.pending.clear();
  }

  private async draft(key: string, label: string, batch: T[]) {
    const threadId = await this.thread(key, label);
    const reply = await this.assistant.turn(
      threadId,
      this.options.prompt(label, batch),
      AbortSignal.timeout(DEFAULT_AGENT_RUN_TIMEOUT_MS),
      { opendotsSource: this.options.source },
    );
    if (this.options.banner && !/^\s*Skipped:/i.test(reply))
      this.banner(
        `${this.options.app} draft ready`,
        `${label} · open OpenDots`,
      );
  }

  // One conversation per chat, so the Dot keeps what was said before.
  private async thread(key: string, label: string) {
    const known = this.workspace.chatThread(key);
    if (known) {
      try {
        this.workspace.requireThread(known);
        return known;
      } catch {
        // The conversation was deleted; make a new one below.
      }
    }
    const created = await this.assistant.createConversation(
      this.options.dotId,
      `${this.options.app}: ${label}`.slice(0, 120),
    );
    this.workspace.bindChatThread(key, created.id);
    return created.id;
  }
}
