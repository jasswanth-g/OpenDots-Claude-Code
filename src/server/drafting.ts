import { execFile } from 'node:child_process';
import { DEFAULT_AGENT_RUN_TIMEOUT_MS } from './platform-config.js';
import type { Platform } from './platform.js';
import type { WorkspaceStore } from './workspace.js';
import type { IncomingLine } from '../shared/messenger-types.js';

// Shared by the Teams and WhatsApp watchers: a burst of messages from one
// chat is collected, the Messenger Dot is asked for a draft in that chat's own
// conversation, the draft is kept for the Messenger page, and a banner says
// when it is ready. Nothing is sent here: only the owner sends, from that page.

type Assistant = Pick<Platform, 'createConversation' | 'turn'>;
type Workspace = Pick<
  WorkspaceStore,
  'requireThread' | 'chatThread' | 'bindChatThread' | 'addDraft' | 'closeDrafts'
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
  // The burst as the Messenger page shows it above the draft.
  incoming: (label: string, batch: T[]) => IncomingLine[];
}

const SKIPPED = /^\s*Skipped:\s*/i;
// The Dot is asked for the reply alone, but may still label it.
const LABEL = /^\s*(\*\*)?draft( reply)?:(\*\*)?\s*/i;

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

  // The owner answered in that chat themselves, so a draft is moot: the one
  // being collected and the one waiting on the Messenger page.
  cancel(key: string) {
    const entry = this.pending.get(key);
    if (entry) clearTimeout(entry.timer);
    this.pending.delete(key);
    this.workspace.closeDrafts(key, 'answered');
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
    const skipped = SKIPPED.test(reply);
    this.workspace.addDraft({
      app: this.options.app === 'Teams' ? 'teams' : 'whatsapp',
      chatKey: key,
      chatName: label,
      incoming: this.options.incoming(label, batch),
      text: reply.replace(skipped ? SKIPPED : LABEL, '').trim(),
      status: skipped ? 'skipped' : 'waiting',
      threadId,
    });
    if (this.options.banner && !skipped)
      this.banner(
        `${this.options.app} draft ready`,
        `${label} · open Messenger in OpenDots`,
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
