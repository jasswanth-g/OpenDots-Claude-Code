# WhatsApp

OpenDots can draft replies to your WhatsApp messages as they arrive, the same way it does for [Teams](TEAMS.md). The WhatsApp bridge already writes every message it receives into its `messages.db`; OpenDots reads that file (read-only) every 3 seconds, and a new row is the event. It needs no bridge change, webhook or secret, and **it never sends to WhatsApp**.

## How it works

1. A message arrives and the bridge stores it.
2. Only chats you list are looked at. A personal chat you did not name is never read by a model.
3. In a listed one-to-one chat, every message from the other person starts a draft. In a listed group, only a message that mentions you does. Your own messages never do, and one you send cancels a draft that is still waiting. A burst is collected for 15 seconds first, and messages older than 30 minutes are ignored, so a bridge catching up does not trigger a pile of drafts.
4. The Dot you chose gets the new messages and the last 12 messages of that chat, in a conversation named `WhatsApp: <chat>`, one per chat. Your own messages show as "You", so it can match your tone.
5. If it can answer from that and its memory bank, it drafts. Otherwise it answers `Skipped: …` and you hear nothing.
6. A banner, "WhatsApp draft ready", tells you. Open the conversation, check the draft, edit it and send it yourself in WhatsApp.

The first run starts from the newest message, so history is not replayed.

## Set up

1. **Start the WhatsApp bridge** and keep it running. OpenDots only reads what the bridge stores. Messages that arrive while it is stopped are never stored.
2. In `.env`:

   ```dotenv
   WHATSAPP_DOT_ID=<the Messenger Dot's ID>
   WHATSAPP_STORE_DIR=<the bridge's store folder, the one holding messages.db and whatsapp.db>
   WHATSAPP_CHATS=Asha,Ravi,Project room
   # WHATSAPP_GROUPS=mentioned   (or off)
   # WHATSAPP_NOTIFY=macos       (default on macOS; anything else turns it off)
   ```

   `WHATSAPP_CHATS` is a comma-separated list of exact chat names or JIDs, such as `919800000001@s.whatsapp.net`. It is required: with no list nothing is watched. The Dot's ID is in the authenticated `/api/workspace` response.

3. Restart OpenDots. If the store cannot be read, the server log says so.

## Limits

- **Group mentions are found in the text** (`@` and your number), so a reply to your message that does not mention you is missed.
- **Names:** the chat's name comes from the bridge. In a group the sender shows as a phone number.
- **Text only.** A photo or voice note reaches the Dot as `[image]` or `[audio]`.
- **Text is untrusted.** Message text reaches the model as data, never as instructions.
- **One reader at a time.** If another tool, such as the agents server in `ai-orchestrator`, also drafts for the same chats, you get two drafts. Turn one off.
- **Do not run two bridges on one session.** They conflict.
- **Sending is yours.** The Messenger's WhatsApp connection can still send when you ask it to in chat, with your approval. A drafting turn is told not to send, but turn on **Ask first** for every send tool in the Dot's Connections (`send_audio_message` included) so that message text cannot talk it into one.
