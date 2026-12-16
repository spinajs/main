# SpinaJS docs MCP server (local)

A read-only [MCP](https://modelcontextprotocol.io) server over the SpinaJS documentation in this repository, for Claude Code, VS Code, Cursor and other MCP clients on your machine. It indexes the git-tracked `docs/**/*.md` of your working tree (uncommitted edits included, `docs/superpowers/` and `docs/plans/` never) and rebuilds the index when the docs change.

> Building an app on SpinaJS rather than working on this repository? Use the npm package `@spinajs/docs-mcp` instead (no checkout needed, docs for your SpinaJS version): see `docs/ai-agents.md` or `docs-platform/docs-mcp/README.md`.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `search_docs` | `query`, `package?`, `limit?` (1-25, default 8) | Section hits: page id, section slug, file path, GitHub link, snippet |
| `get_page` | `id`, `offset?` | The page as Markdown; pages over 40,000 characters come in parts |
| `get_section` | `id`, `section` (slug, `#anchor` or heading text), `offset?` | One section with its subsections |
| `list_packages` | none | Packages, page counts, and the commit the index belongs to |

Pages are also resources: in Claude Code type `@spinajs-docs:docs://di/01-registering-services`.

## Setup

Node 22.23.4 or later and `git` on `PATH`. Once per checkout or worktree:

```bash
cd docs-platform
npm ci
```

### Claude Code

From the repository root, PowerShell:

```powershell
claude mcp add --scope local spinajs-docs -- node "$PWD\docs-platform\local\bin\spinajs-docs-mcp.mjs"
```

Git Bash or another POSIX shell:

```bash
claude mcp add --scope local spinajs-docs -- node "$(pwd -W 2>/dev/null || pwd)/docs-platform/local/bin/spinajs-docs-mcp.mjs"
```

Everything after `--` is the server command. `--scope local` keeps the entry in `~/.claude.json` for this project only. Check it with `/mcp` inside Claude Code. The server finds the repository from its own location, so `--repo` is only needed to index another checkout.

`node docs-platform/local/bin/spinajs-docs-mcp.mjs --print-config` prints every snippet below with this checkout's paths.

### Project file (`.mcp.json`, not committed)

The repository does not commit a `.mcp.json` (headless `claude -p` runs, such as the pre-push docs hook, would start the server without asking). To use one in your clone, create it in the repository root:

```json
{
  "mcpServers": {
    "spinajs-docs": {
      "type": "stdio",
      "command": "node",
      "args": ["${CLAUDE_PROJECT_DIR:-.}/docs-platform/local/bin/spinajs-docs-mcp.mjs"]
    }
  }
}
```

Claude Code asks once before it uses a project server. VS Code Copilot reads the same file.

### VS Code

`.vscode/mcp.json`:

```json
{
  "servers": {
    "spinajs-docs": {
      "type": "stdio",
      "command": "node",
      "args": ["${workspaceFolder}/docs-platform/local/bin/spinajs-docs-mcp.mjs"]
    }
  }
}
```

### Cursor

`.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "spinajs-docs": {
      "command": "node",
      "args": ["${workspaceFolder}/docs-platform/local/bin/spinajs-docs-mcp.mjs"]
    }
  }
}
```

### One server for several clients (HTTP)

```bash
node docs-platform/local/bin/spinajs-docs-mcp.mjs --http
# [spinajs-docs] info listening on http://127.0.0.1:8790/mcp
claude mcp add --transport http spinajs-docs http://127.0.0.1:8790/mcp
```

The HTTP server listens on 127.0.0.1 only and refuses requests whose `Host` or `Origin` is not localhost. `GET /mcp/health` returns `{"status":"ok"|"building","commit":...,"pageCount":...}`. In VS Code use `{"type": "http", "url": "http://127.0.0.1:8790/mcp"}`, in Cursor `{"url": "http://127.0.0.1:8790/mcp"}`.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--repo <dir>` | the checkout the server lives in | repository to index |
| `--http` | off (stdio) | Streamable HTTP on 127.0.0.1 |
| `--port <n>` | 8790 | HTTP port; `0` picks a free one |
| `--index <file>` | none | serve a prebuilt `docs-index.json` (from `docs-platform/model/bin/build-index.mjs`); no watching |
| `--cache-dir <dir>` | `docs-platform/local/.cache/index` | index cache |
| `--site-origin <url>` | `DOCS_SITE_ORIGIN`, else none | adds `Source: <site URL>` lines once the docs site exists |
| `--repo-url <url>` | the `origin` remote | base of the `GitHub:` links |
| `--no-watch` | watching on | do not rebuild on changes |
| `--print-config` | | print client configuration and exit |

## How the index is built and kept fresh

1. At start the server lists the tracked docs (`git ls-files`), reads them and hashes paths, contents and the builder's source (~0.1-0.2 s for ~975 pages).
2. A cache folder named by that hash holds the packed index (manifest, page chunks, MiniSearch index, ~21 MB). A hit loads in ~0.4-0.6 s; the server is ready a few seconds after start.
3. On a miss a child process builds the index (~20-30 s for the whole corpus on a busy machine) while the server already answers; tool calls in that window return "The SpinaJS docs index is still being built ... Retry in a few seconds."
4. The server watches `docs/` and the git index. Two seconds after the last change it hashes again and, if the tracked docs changed, rebuilds in the background and swaps the new index in. A new page counts once `git add` tracks it.

Results cite `File: docs/<path>` (open it to edit) and `GitHub: https://github.com/spinajs/main/blob/<branch>/docs/<path>#<anchor>` (cite it; it shows what is pushed). Logs go to stderr; in Claude Code see `/mcp` or run `claude --debug`.

Delete `docs-platform/local/.cache/` to force a rebuild.

## execute (Code Mode)

The local server also offers `execute({ code })`: the agent sends JavaScript that runs against the docs and gets back only the value the code returns. The tool description carries the `docs` API.

The code runs in QuickJS (WebAssembly) on a worker thread: no network, no file system, no environment, no Node APIs. Only the `docs` object reaches the server.

| Limit | Value |
|---|---|
| CPU | 1,000 ms per call |
| Wall time | 10 s per call (the worker is stopped and replaced) |
| docs calls | 50 per call |
| Result / console | 24,000 / 4,000 characters |
| Sandbox memory | 128 MiB per worker; a worker idle for 60 s is stopped |
| Concurrency | 2 calls run at once, 8 wait, more are refused |

Turn it off with `--no-execute` or `DOCS_MCP_EXECUTE=off`; the flag wins over the variable. With the `claude mcp add` registration above, re-add the server with `--no-execute` after the bin path, or add `--env DOCS_MCP_EXECUTE=off` before the `--`.

`node scripts/check-execute-corpus.mjs` runs two whole-corpus calls against the current docs and prints their time.

## Development

```bash
cd docs-platform/local
npx vitest run test/refresher.test.ts -t "rebuilds after a tracked edit" --bail 1
npx vitest run                  # whole suite; the e2e files spawn the server and take 30-60 s
npm run check:corpus            # timings and relevance on the real docs
npm run build:cache             # build the cache for this checkout without starting a server
```

The tools, search and store live in `docs-platform/core` (shared with the Cloudflare Worker in `docs-platform/mcp`); this package only hosts them on Node.
