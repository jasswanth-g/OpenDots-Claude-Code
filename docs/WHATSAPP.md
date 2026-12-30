# WhatsApp

OpenDots can draft replies to your WhatsApp messages as they arrive, the same way it does for [Teams](TEAMS.md). The WhatsApp bridge already writes every message it receives into its `messages.db`; OpenDots reads that file (read-only) every 3 seconds, and a new row is the event. It needs no bridge change, webhook or secret, and **it sends to WhatsApp only when you press Send** on the Messenger page.

## How it works

1. A message arrives and the bridge stores it.
2. Only chats you ticked in **Settings** are looked at. A personal chat you did not tick is never read by a model.
3. In a ticked one-to-one chat, every message from the other person starts a draft. In a ticked group, only a message that mentions you does. Your own messages never do, and one you send cancels a draft that is still waiting. A burst is collected for 15 seconds first, and messages older than 30 minutes are ignored, so a bridge catching up does not trigger a pile of drafts.
4. The Dot you chose gets the new messages and the last 12 messages of that chat, in a conversation named `WhatsApp: <chat>`, one per chat. Your own messages show as "You", so it can match your tone.
5. If it can answer from that and its memory bank, it drafts. Otherwise it answers `Skipped: …` and you hear nothing.
6. A banner, "WhatsApp draft ready", tells you. Open **Messenger** in the sidebar: the draft waits in the **Inbox** with the message it answers. Edit it, press **Send**, then confirm. It goes out through the bridge, exactly as you see it.
7. If you reply in WhatsApp yourself, the draft closes. If a newer message gets a newer draft, the newer one takes its place. **Dismiss** drops a draft; **Open conversation** takes you to the Dot's chat to ask for a rewrite. **Earlier** lists what was sent, dismissed, replaced or skipped, with the reason for a skip.

The first run starts from the newest message, so history is not replayed.

## Set up

Everything is chosen on the **Messenger** page; nothing goes in `.env`.

1. **Connection** tab: press **Start WhatsApp** and link your phone. OpenDots only reads what the bridge stores, so messages that arrive while it is stopped are never stored.
2. **Settings** tab: choose the Dot that writes the drafts, tick **Draft replies for WhatsApp**, and tick the chats to draft for. The list shows the chats the bridge knows, newest first; search finds the rest. Only ticked chats are ever read. For a ticked group, choose whether to draft when you are mentioned or never.
3. Press **Save**. It applies at once, with no restart. The Dot you chose, and its draft conversations, are then left out of the sidebar's Dots and recent chats: you reach them from the Messenger page (**Open conversation** on a draft), and still edit the Dot under Dot settings and Connections. If drafting cannot start yet (for example, no message was stored so far), the tab says why, and it starts by itself once the cause is gone.

Optional, in `.env`: `WHATSAPP_NOTIFY=off` turns the banner off, and `WHATSAPP_STORE_DIR` points at another bridge's store folder. The old `WHATSAPP_DOT_ID`, `WHATSAPP_CHATS` and `WHATSAPP_GROUPS` are read only as first values, until you save a choice on the page.

## The bridge, built in

The bridge's code lives in `whatsapp-bridge/` (adapted from [lharries/whatsapp-mcp](https://github.com/lharries/whatsapp-mcp), MIT). The Connection tab has a **Start WhatsApp** button: it builds the bridge with Go (install it from go.dev/dl; the first build takes a minute or two) and runs it as a child of OpenDots. **Stop** ends only that process. If OpenDots restarts, the bridge stops with it; set `WHATSAPP_BRIDGE_AUTOSTART=on` in `.env` to start it again automatically.

The session and message databases live in `data/whatsapp/store` unless you set `WHATSAPP_STORE_DIR`. To keep your existing phone link and the Claude Code WhatsApp connector working, point `WHATSAPP_STORE_DIR` at the old bridge's `store` folder and stop the old bridge first: two bridges on one session conflict.

## The Connection tab

**Messenger** in the sidebar has a **Connection** tab. It shows whether the bridge is live and, while the phone is not linked, the pairing QR code: open WhatsApp on your phone, then Settings, Linked devices, Link a device, and scan it. The page flips to **Live** by itself once you do. It also shows when the last message reached `messages.db` and which chats are being drafted for.

It asks the bridge's `/api/status` (localhost only, default `http://127.0.0.1:8080`; set `WHATSAPP_BRIDGE_URL` to change it). That endpoint exists in the patched `whatsapp-bridge/main.go`; an unpatched bridge shows as "Bridge not running".

## Limits

- **Group mentions are found in the text** (`@` and your number), so a reply to your message that does not mention you is missed.
- **Names:** the chat's name comes from the bridge. In a group the sender shows as a phone number.
- **Text only.** A photo or voice note reaches the Dot as `[image]` or `[audio]`.
- **Text is untrusted.** Message text reaches the model as data, never as instructions.
- **One reader at a time.** If another tool, such as the agents server in `ai-orchestrator`, also drafts for the same chats, you get two drafts. Turn one off.
- **Do not run two bridges on one session.** They conflict.
- **Sending is yours.** Send works only for a waiting draft, only to a chat ticked in Settings, and only while the bridge is live. A sent message cannot be taken back from OpenDots. Separately, the Messenger's WhatsApp connection can still send when you ask it to in chat, with your approval. A drafting turn is told not to send, but turn on **Ask first** for every send tool in the Dot's Connections (`send_audio_message` included) so that message text cannot talk it into one.
