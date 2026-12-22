# Run OpenDots in the background (macOS)

`deployment/macos/service.sh` installs OpenDots as a per-user launch agent. It starts when you log in, restarts within seconds if it stops, and needs no admin rights. This is what keeps the Messenger, scheduled tasks, the [Teams](TEAMS.md) and [WhatsApp](WHATSAPP.md) watchers and the [Memory bank connector](MEMORY-BANK.md) available without a terminal.

```sh
deployment/macos/service.sh install     # build, install and start
deployment/macos/service.sh update      # rebuild and restart after code changes
deployment/macos/service.sh restart     # restart after editing .env
deployment/macos/service.sh status
deployment/macos/service.sh stop        # until next login; "start" brings it back
deployment/macos/service.sh uninstall
```

It runs the built app (`npm run build`, then `dist/server/server/index.js`) from this folder, so it reads this folder's `.env`, and serves the web app itself at http://localhost:4310. Logs go to `~/Library/Logs/OpenDots/server.log`.

## Good to know

- **Code changes need `update`.** The service runs the build, not your source files.
- **`.env` changes need `restart`.**
- **Do not run `npm run dev` at the same time.** Both want port 4310. Run `stop` first, then `start` when you are done.
- **Node and the Claude CLI are found at install time.** The job records the Node and `claude` in use when you run `install` (with nvm, that is the active version's folder). After changing Node versions, run `install` again.
- **Full Disk Access for Teams.** The Teams watcher reads the macOS notification database. A background job needs that permission for the `node` program itself: System Settings, Privacy & Security, Full Disk Access, add the `node` that `install` printed in its PATH (`launchctl print gui/$(id -u)/com.opendots.server` shows it). Without it the log says the database is blocked. The WhatsApp watcher needs no such permission.
- **No log rotation.** The log grows. Delete or truncate it when it gets large (`: > ~/Library/Logs/OpenDots/server.log`).
- **Your Mac must be awake.** Nothing runs while it sleeps, and messages received meanwhile are not drafted afterwards.
