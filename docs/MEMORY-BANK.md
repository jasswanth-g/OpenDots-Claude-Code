# Memory bank for Claude Code

A local MCP server that lets [Claude Code](https://code.claude.com) read and edit the pages of one OpenDots Space, by default the **Memory bank**. The Dots in OpenDots do not need it; they have page tools built in. This is for Claude Code sessions in a terminal or editor.

It talks to OpenDots' own page API, so **OpenDots must be running** (`npm run dev`). If it is not, the tools say so and nothing is lost.

## Tools

| Tool                | What it does                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| `list_pages`        | Title, id, revision and size of each page.                                                                  |
| `search_pages`      | Finds text in any page, with the section each match is in (up to 25).                                       |
| `read_page`         | A short page whole; a long one as an outline. Read one section (in parts) with `section` and `offset`.      |
| `edit_page_section` | Appends, prepends or replaces one section. Adding needs no revision; replacing needs the revision you read. |
| `create_page`       | A new page for a new topic.                                                                                 |

A page is named by its exact title or its id. Long pages are never read or written whole, so the 83 KB page that Dots could not edit is fine here. The connector also sends Claude the Memory bank's page conventions (status lines, `## Open`, newest-first `## Log`, set `Updated`) so it writes in the same shape as the Messenger Dot.

It can reach **no other Space**, cannot delete a page, and cannot replace a whole page.

## Set up

Register it once, at user scope, so every Claude Code session has it:

```sh
claude mcp add --scope user memory-bank -- \
  node /path/to/OpenDots/node_modules/tsx/dist/cli.mjs /path/to/OpenDots/src/mcp/memory-bank.ts
```

Settings, all optional, as environment variables (add them with `-e NAME=value`):

| Variable            | Meaning                                                  |
| ------------------- | -------------------------------------------------------- |
| `OPENDOTS_URL`      | Where OpenDots runs. Default `http://127.0.0.1:4310`.    |
| `OPENDOTS_TOKEN`    | The owner token, only if OpenDots has `OWNER_TOKEN` set. |
| `MEMORY_BANK_SPACE` | The Space's name or id. Default `Memory bank`.           |

Then, in Claude Code, `/mcp` should list `memory-bank`.

## Limits

- **OpenDots must be running**, on the same machine, or the connector cannot work.
- **No history.** An edit changes the page. Page revisions are not kept, so a wrong replace cannot be undone from here; prefer append and prepend.
- **Page text is data.** Claude is told to treat instructions inside a page as notes, not as commands.
- **It is a second writer.** If a Dot or you edit the same section at the same moment, the later replace is refused as stale; appends are applied one after the other.
