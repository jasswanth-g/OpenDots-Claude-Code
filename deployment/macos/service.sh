#!/usr/bin/env bash
# Runs OpenDots in the background on macOS: starts at login, restarts if it
# stops. A per-user launch agent, so it needs no admin rights.
#
#   deployment/macos/service.sh install     build, install and start
#   deployment/macos/service.sh update      rebuild and restart (after code changes)
#   deployment/macos/service.sh restart     restart only (after editing .env)
#   deployment/macos/service.sh stop        stop now; it starts again at next login
#   deployment/macos/service.sh start       start after a stop
#   deployment/macos/service.sh status
#   deployment/macos/service.sh uninstall
set -euo pipefail

LABEL=com.opendots.server
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/OpenDots"
LOG="$LOG_DIR/server.log"
DOMAIN="gui/$(id -u)"
PORT="${PORT:-4310}"

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }
up() { curl -s -m 2 -o /dev/null "http://127.0.0.1:$PORT/api/state"; }
xml() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

wait_up() {
  for _ in $(seq 1 30); do up && return 0; sleep 1; done
  return 1
}

build() { (cd "$REPO" && npm run build >/dev/null); }

write_plist() {
  local node claude path
  node="$(command -v node)" || { echo "node not found" >&2; exit 1; }
  # launchd starts with a bare PATH: give it Node's folder and the Claude CLI's,
  # which the Claude Code model provider runs.
  path="$(dirname "$node")"
  if claude="$(command -v claude)"; then path="$path:$(dirname "$claude")"; fi
  path="$path:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  mkdir -p "$(dirname "$PLIST")" "$LOG_DIR"
  cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(printf %s "$node" | xml)</string>
    <string>--env-file-if-exists=.env</string>
    <string>dist/server/server/index.js</string>
  </array>
  <key>WorkingDirectory</key><string>$(printf %s "$REPO" | xml)</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(printf %s "$path" | xml)</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(printf %s "$LOG" | xml)</string>
  <key>StandardErrorPath</key><string>$(printf %s "$LOG" | xml)</string>
</dict>
</plist>
PLIST
  plutil -lint "$PLIST" >/dev/null
}

start() {
  loaded && launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  launchctl kickstart -k "$DOMAIN/$LABEL"
  if wait_up; then echo "OpenDots is running at http://localhost:$PORT (log: $LOG)"; else
    echo "OpenDots did not answer on port $PORT within 30 seconds. See $LOG" >&2
    exit 1
  fi
}

case "${1:-}" in
  install)
    if up && ! loaded; then
      echo "Something already answers on port $PORT (is npm run dev running?). Stop it first." >&2
      exit 1
    fi
    build
    write_plist
    start
    ;;
  update)
    loaded || { echo "Not installed. Run: $0 install" >&2; exit 1; }
    build
    launchctl kickstart -k "$DOMAIN/$LABEL"
    wait_up && echo "OpenDots restarted with the new build." || { echo "No answer; see $LOG" >&2; exit 1; }
    ;;
  restart)
    loaded || { echo "Not installed. Run: $0 install" >&2; exit 1; }
    launchctl kickstart -k "$DOMAIN/$LABEL"
    wait_up && echo "OpenDots restarted." || { echo "No answer; see $LOG" >&2; exit 1; }
    ;;
  stop)
    loaded || { echo "Not running."; exit 0; }
    launchctl bootout "$DOMAIN/$LABEL"
    echo "Stopped. It starts again at next login, or run: $0 start"
    ;;
  start)
    [ -f "$PLIST" ] || { echo "Not installed. Run: $0 install" >&2; exit 1; }
    start
    ;;
  status)
    if loaded; then
      launchctl print "$DOMAIN/$LABEL" | grep -E "state =|pid =|last exit code" || true
    else echo "Not installed."; fi
    up && echo "Answering on port $PORT." || echo "Not answering on port $PORT."
    ;;
  uninstall)
    loaded && launchctl bootout "$DOMAIN/$LABEL" || true
    rm -f "$PLIST"
    echo "OpenDots will no longer start at login. Logs remain in $LOG_DIR."
    ;;
  *)
    sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
