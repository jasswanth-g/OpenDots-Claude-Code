# WhatsApp bridge

A small Go program that links to your WhatsApp account (as a linked device), stores incoming messages in `messages.db` and exposes a localhost-only REST API on `127.0.0.1:8080`: `/api/status` (connection state and the pairing QR code), `/api/send` and `/api/download`.

Adapted from [lharries/whatsapp-mcp](https://github.com/lharries/whatsapp-mcp) (MIT, see `LICENSE`). OpenDots starts and stops it from the WhatsApp screen; see `docs/WHATSAPP.md`.

Set `WHATSAPP_STORE_DIR` to choose where `whatsapp.db` (the session) and `messages.db` live. By hand: `go run .`
