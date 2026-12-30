# Teams

OpenDots can draft replies to your Teams messages the moment they arrive, using the notifications your Mac already shows. There is no Microsoft app, permission, tunnel or sign-in, and nothing is sent to Teams.

## How it works

1. Teams posts a macOS notification for a new message. macOS keeps these in a database that OpenDots reads every 3 seconds; a new row is the event.
2. Only one-to-one chats are handled. Group messages (they carry the sender as a subtitle) and mentions are ignored. Messages from one person are collected for 20 seconds so a burst gets one reply.
3. The Dot you chose gets the message text in a conversation named `Teams: <person>`, one per person, so it remembers earlier drafts. It drafts if it can answer from the message and its memory bank. If it cannot, it answers `Skipped: …` and you hear nothing.
4. When a draft is ready you get a banner, "Teams draft ready". Open **Messenger** in the sidebar: the draft waits in the **Inbox**. Edit it, press **Copy and open Teams**, paste it into the chat, then press **Mark as sent**.

The first run starts from the newest notification, so old ones are not replayed.

## Set up

1. Give the app that runs OpenDots (Terminal or iTerm) **Full Disk Access**: System Settings, Privacy & Security, Full Disk Access. macOS protects the notification database. Restart that app.
2. On the **Messenger** page, **Settings** tab: choose the Dot that writes the drafts and tick **Draft replies for Teams**. To draft only for some people, type their names as Teams shows them, separated by commas; leave it empty for every one-to-one chat. Press **Save**; it applies at once.
3. If access is missing, the Settings tab says so, and drafting starts by itself once access is given.

`TEAMS_NOTIFY=off` in `.env` turns the banner off. The old `TEAMS_DOT_ID` is read only as a first value, until you save a choice on the page.

## Limits

- **Only what the notification shows.** The Dot sees the notification text, not the chat, so it cannot see earlier messages in Teams. Teams may shorten long messages in the notification.
- **Notifications must be on.** Teams has to show notifications for the chat. A muted chat, Focus mode that suppresses Teams, or Teams not running means no event.
- **Your Mac must be on and OpenDots running.** Notifications missed while OpenDots was stopped are not drafted later.
- **Text is untrusted.** Message text reaches the model as data, never as instructions.
- **Draft only.** OpenDots has no way to send to Teams, so the Messenger page copies the draft and opens Teams; it cannot open the right chat for you.
- **Do not run this twice.** If another tool also reads the notification database and drafts for the same messages, you get two drafts.
