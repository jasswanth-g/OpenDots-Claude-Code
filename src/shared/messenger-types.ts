// A reply the Messenger Dot drafted for one watched chat, as the Messenger
// page shows it. waiting: for the owner to send or dismiss. sent: the owner
// sent it. dismissed: the owner dropped it. replaced: a newer draft took its
// place. answered: the owner replied in the chat themselves. skipped: the Dot
// chose not to draft, and `text` holds its reason.
export type DraftStatus =
  'waiting' | 'sent' | 'dismissed' | 'replaced' | 'answered' | 'skipped';

type MessengerApp = 'whatsapp' | 'teams';

export interface IncomingLine {
  from: string;
  text: string;
  at: string;
}

export interface MessengerDraft {
  id: string;
  app: MessengerApp;
  // `whatsapp:<chat JID>` or `teams:<person>`.
  chatKey: string;
  chatName: string;
  incoming: IncomingLine[];
  text: string;
  status: DraftStatus;
  // The Dot conversation the draft was written in.
  threadId: string;
  createdAt: number;
  closedAt?: number;
}

export interface MessengerInbox {
  // The Dot that writes the drafts, so the app can keep it and its
  // conversations out of the ordinary Dot and chat lists. Empty if none.
  dotId: string;
  waiting: MessengerDraft[];
  // Newest first: what was sent, dismissed, replaced, answered or skipped.
  recent: MessengerDraft[];
}

// Who the Messenger drafts for, chosen on the Messenger page.
export interface MessengerSettings {
  // The Dot that writes the drafts; empty until one is chosen.
  dotId: string;
  whatsapp: {
    enabled: boolean;
    // Chat JIDs. Only these chats are ever read by a model.
    chats: string[];
    groups: 'mentioned' | 'off';
  };
  teams: {
    enabled: boolean;
    // Names as Teams shows them; empty means every one-to-one chat.
    people: string[];
  };
}

export interface MessengerChat {
  jid: string;
  name: string;
  group: boolean;
  lastMessageAt?: string;
}

export interface MessengerSetup {
  settings: MessengerSettings;
  // The chats the WhatsApp bridge knows, newest first, to pick from.
  chats: MessengerChat[];
  // Why a watcher that is turned on is not running, in plain words.
  problems: { whatsapp?: string; teams?: string };
}
