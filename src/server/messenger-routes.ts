import { Hono } from 'hono';
import { z } from 'zod';
import type {
  MessengerDraft,
  MessengerInbox,
  MessengerSettings,
  MessengerSetup,
} from '../shared/messenger-types.js';
import type { WorkspaceStore } from './workspace.js';

// The Messenger page: the drafts that wait for the owner, and the only place
// a WhatsApp message is sent from. A send happens on the owner's own request
// for one draft, with the text they saw, never from a model's turn.

type Drafts = Pick<
  WorkspaceStore,
  'waitingDrafts' | 'recentDrafts' | 'draft' | 'closeDraft'
>;

export interface MessengerOptions {
  // Chat JIDs (or exact chat names) the owner picked; only these are sent to.
  // The Dot that writes the drafts; empty if none is chosen.
  dotId: () => string;
  chats: () => string[];
  // Sends one text to a WhatsApp chat. Throws, in plain words, when it fails.
  sendWhatsApp: (chatJid: string, text: string) => Promise<void>;
  // Who to draft for: what is chosen, and saving a new choice. Save throws,
  // in plain words, when the choice cannot work.
  setup: () => MessengerSetup;
  save: (settings: MessengerSettings) => MessengerSetup;
}

const MAX_TEXT = 4000;
const WHATSAPP = 'whatsapp:';
const body = z.object({ text: z.string().trim().min(1).max(MAX_TEXT) });
const names = z.array(z.string().trim().min(1).max(200)).max(500);
const settingsBody = z.object({
  dotId: z.string().max(200),
  whatsapp: z.object({
    enabled: z.boolean(),
    chats: names,
    groups: z.enum(['mentioned', 'off']),
  }),
  teams: z.object({ enabled: z.boolean(), people: names }),
});

// Sends through the local bridge, which listens on localhost only.
export const bridgeSender =
  (bridgeUrl: string, fetcher: typeof fetch = fetch) =>
  async (chatJid: string, text: string) => {
    let response: Response;
    try {
      response = await fetcher(`${bridgeUrl}/api/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: chatJid, message: text }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new Error(
        'The WhatsApp bridge is not running. Start it on the Connection tab, then send again.',
      );
    }
    const result = (await response.json().catch(() => ({}))) as {
      success?: unknown;
    };
    if (!response.ok || result.success !== true)
      throw new Error(
        'WhatsApp did not accept the message. Check that the Connection tab says Live, then send again.',
      );
  };

export function messengerRoutes(drafts: Drafts, options?: MessengerOptions) {
  const app = new Hono();
  const sending = new Set<string>();
  const listed = (draft: MessengerDraft) => {
    const names = (options?.chats() ?? []).map((chat) => chat.toLowerCase());
    return (
      names.includes(draft.chatKey.slice(WHATSAPP.length).toLowerCase()) ||
      names.includes(draft.chatName.toLowerCase())
    );
  };
  const inbox = (): MessengerInbox => ({
    dotId: options?.dotId() ?? '',
    waiting: drafts.waitingDrafts(),
    recent: drafts.recentDrafts(),
  });

  app.get('/messenger', (c) => c.json(inbox()));

  if (options) {
    app.get('/messenger/settings', (c) => c.json(options.setup()));
    app.put('/messenger/settings', async (c) => {
      const parsed = settingsBody.safeParse(
        await c.req.json().catch(() => undefined),
      );
      if (!parsed.success)
        return c.json({ error: 'Those settings are not valid.' }, 400);
      try {
        return c.json(options.save(parsed.data));
      } catch (error) {
        return c.json(
          { error: error instanceof Error ? error.message : 'Not saved.' },
          400,
        );
      }
    });
  }

  app.post('/messenger/drafts/:id/send', async (c) => {
    const parsed = body.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success)
      return c.json(
        { error: `Write a message of up to ${MAX_TEXT} characters.` },
        400,
      );
    const id = c.req.param('id');
    const draft = drafts.draft(id);
    if (!draft) return c.json({ error: 'That draft no longer exists.' }, 404);
    if (draft.status !== 'waiting' || sending.has(id))
      return c.json(
        { error: 'That draft is no longer waiting to be sent.' },
        409,
      );
    if (draft.app !== 'whatsapp' || !draft.chatKey.startsWith(WHATSAPP))
      return c.json(
        { error: 'OpenDots can send only to WhatsApp. Copy this one.' },
        400,
      );
    if (!options || !listed(draft))
      return c.json(
        {
          error: `${draft.chatName} is no longer picked in Settings, so nothing was sent.`,
        },
        403,
      );
    sending.add(id);
    try {
      await options.sendWhatsApp(
        draft.chatKey.slice(WHATSAPP.length),
        parsed.data.text,
      );
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : 'Sending failed.' },
        502,
      );
    } finally {
      sending.delete(id);
    }
    // By id, whatever happened meanwhile: the watcher may already have seen
    // this very message arrive as the owner's own and closed the draft.
    drafts.closeDraft(id, 'sent', parsed.data.text);
    return c.json(inbox());
  });

  // The owner sent it themselves in the app (the only way for Teams).
  app.post('/messenger/drafts/:id/sent', async (c) => {
    const parsed = body.safeParse(await c.req.json().catch(() => undefined));
    const draft = drafts.draft(c.req.param('id'));
    if (!draft) return c.json({ error: 'That draft no longer exists.' }, 404);
    if (draft.status === 'waiting')
      drafts.closeDraft(
        draft.id,
        'sent',
        parsed.success ? parsed.data.text : undefined,
      );
    return c.json(inbox());
  });

  app.post('/messenger/drafts/:id/dismiss', (c) => {
    const draft = drafts.draft(c.req.param('id'));
    if (!draft) return c.json({ error: 'That draft no longer exists.' }, 404);
    if (draft.status === 'waiting') drafts.closeDraft(draft.id, 'dismissed');
    return c.json(inbox());
  });

  return app;
}
