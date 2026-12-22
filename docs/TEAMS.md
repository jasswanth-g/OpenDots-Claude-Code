# Teams

OpenDots can draft replies to your Teams messages the moment they arrive, using the notifications your Mac already shows. There is no Microsoft app, permission, tunnel or sign-in, and nothing is sent to Teams.

## How it works

1. Teams posts a macOS notification for a new message. macOS keeps these in a database that OpenDots reads every 3 seconds; a new row is the event.
2. Only one-to-one chats are handled. Group messages (they carry the sender as a subtitle) and mentions are ignored. Messages from one person are collected for 20 seconds so a burst gets one reply.
3. The Dot you chose gets the message text in a conversation named `Teams: <person>`, one per person, so it remembers earlier drafts. It drafts if it can answer from the message and its memory bank. If it cannot, it answers `Skipped: …` and you hear nothing.
4. When a draft is ready you get a banner, "Teams draft ready". Open the conversation, check the draft, edit it, and send it yourself in Teams.

The first run starts from the newest notification, so old ones are not replayed.

## Set up

1. Give the app that runs OpenDots (Terminal or iTerm) **Full Disk Access**: System Settings, Privacy & Security, Full Disk Access. macOS protects the notification database. Restart that app.
2. In `.env`, set `TEAMS_DOT_ID` to the Dot that should draft (its ID is in the authenticated `/api/workspace` response).
3. Restart OpenDots. If access is missing, the server log says so.

`TEAMS_NOTIFY=off` turns the banner off.

## Limits

- **Only what the notification shows.** The Dot sees the notification text, not the chat, so it cannot see earlier messages in Teams. Teams may shorten long messages in the notification.
- **Notifications must be on.** Teams has to show notifications for the chat. A muted chat, Focus mode that suppresses Teams, or Teams not running means no event.
- **Your Mac must be on and OpenDots running.** Notifications missed while OpenDots was stopped are not drafted later.
- **Text is untrusted.** Message text reaches the model as data, never as instructions.
- **Draft only.** The Dot has no way to send to Teams. Sending would need its own approval step.
- **Do not run this twice.** If another tool also reads the notification database and drafts for the same messages, you get two drafts.
