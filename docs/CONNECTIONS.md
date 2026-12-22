# Connections

Connections give a Dot tools from remote [MCP](https://modelcontextprotocol.io) servers: email, calendars, issue trackers, notes, or your own services. Each connection belongs to one Dot.

## Add a connection

1. Open a Dot's settings (**Edit specialist**).
2. Under **Connections**, enter a name, the server's Streamable HTTP endpoint (for example `https://example.com/mcp`), and an optional bearer token.
3. Select **Connect**. OpenDots lists the server's tools and saves them.

Use **Refresh** after the server adds or changes tools. Your choices for existing tools are kept.

## Import from Claude Code

If [Claude Code](https://code.claude.com) is set up on the machine that runs OpenDots, a Dot can reuse the local MCP servers you already added there, without connecting them again.

1. Open a Dot's settings (**Edit specialist**).
2. Under **Import from Claude Code**, choose a server and select **Import**.

The list shows the local (stdio) servers in your Claude Code user config, `~/.claude.json`. Remote servers and the connectors on your Claude account are not listed.

- OpenDots stores only the server's name. It reads the command from your Claude Code config each time and starts the server for that one request, so only programs you registered with Claude Code can run.
- The server runs on the OpenDots machine as the OpenDots user, with whatever access it has there. It gets the environment its Claude Code entry sets, not the OpenDots server's secrets.
- Tools, approvals and **Refresh** work as for any other connection. If you remove the server from Claude Code, the Dot's calls to it fail.
- This works with either model provider. It does not work in Docker unless the container has your Claude Code config and the server's program.

## Google Docs

A Dot can read the Google Docs you list for it, and no others.

1. Open a Dot's settings (**Edit specialist**), or create a Dot.
2. Under **Google Docs**, paste the `docs.google.com` links, one per line (up to 20), and save.

- Each document must be shared as **Anyone with the link**. OpenDots fetches it from Google directly and never signs in, so a private document is reported as not shared and nothing is read.
- The Dot is told which documents it has and reads them with its built-in `read_google_doc` tool. A link to any document that is not on the list is refused, even a public one.
- A listed document is allowed as a whole, every tab. A link that names a tab (`?tab=…`) makes that tab the one read by default.
- The Dot gets Markdown without pictures; long documents are read in parts. It is read-only, and covers Docs only, not Sheets or Slides.
- An empty list means no Google Docs access. Changing the list stops that Dot's active turn.

## Approvals

Every tool starts enabled. A tool the server marks as read-only (`readOnlyHint`) runs on its own. Every other tool starts with **Ask first** on.

When a Dot calls an **Ask first** tool, the tool does not run. The server stores the exact connection, tool and arguments, and the Dot shows an approval card in chat with a summary and those stored arguments. The action runs only when you select **Approve & run**, through an owner-only server route. That route runs the stored request, never arguments sent with the approval, and only if the conversation's Dot still has that exact tool enabled. Requests expire after an hour. Each approval runs at most once. Reopening the conversation shows the saved result, or keeps checking while the action is still running. A saved result is only ever shown for the approval that produced it.

The read-only hint comes from the server, so it is only a hint. Turn on **Ask first** for any tool you do not fully trust, and turn off tools a Dot does not need.

Approval cards appear only in the web app. Through Slack or in scheduled runs, an **Ask first** tool tells the Dot to ask you to continue in the web app.

Changing a Dot's connections or tool settings stops that Dot's active turn.

## Security notes

- Tokens are stored in the server's SQLite database and are never sent to the browser. Protect `DATABASE_PATH` the way you protect `.env`.
- Tool results are passed to the model as untrusted data.
- Endpoints must use `http` or `https` and cannot contain credentials in the URL. Local addresses are allowed, so you can run MCP servers on the same machine. Only add servers you trust.
- OAuth-only servers are not supported yet. Use a server that accepts a bearer token, or put a token-authenticated proxy in front of it.
