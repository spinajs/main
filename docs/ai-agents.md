# Using the docs with AI agents

**Docs your agent can read.**

The SpinaJS documentation is published in three forms that coding agents (Claude Code, VS Code Copilot, Cursor and others) can read directly. For the MCP server, run `npm install --save-dev @spinajs/docs-mcp` and add `.mcp.json` to your project.

| Form | Where | Best for |
| --- | --- | --- |
| `llms.txt` | `/llms.txt` on the docs site, with `/llms-full.txt` (everything) and one file per package | Pasting context into a chat, tools that follow the llms.txt convention |
| Markdown per page | Any page URL with `.md` instead of the trailing slash, e.g. `/di/01-registering-services.md`; a package overview is `/<package>/README.md`, the docs home `/README.md` | Fetching one page without HTML |
| MCP server | The npm package `@spinajs/docs-mcp` | Agents that search, open sections and cite pages on their own |

## MCP server

`@spinajs/docs-mcp` runs on your machine, works offline and serves the docs of exactly one SpinaJS version: the package version is the framework version it documents.

| Tool | What it does |
| --- | --- |
| `search_docs` | Section search with `query`, optional `package` and `limit` |
| `get_page` | A page as Markdown; long pages come in parts |
| `get_section` | One section and its subsections |
| `list_packages` | Every package with its page count |
| `execute` | Code Mode: JavaScript in a sandbox against a `docs` API, for questions that span many pages |

### Install

Node 22.23.4 or later. Install it next to your SpinaJS packages, at the same major.minor version:

```bash
npm install --save-dev @spinajs/docs-mcp@~<major.minor of your @spinajs packages>
npx spinajs-docs-mcp --print-config
```

`--print-config` prints the snippets below for the installed version.

### Claude Code

`.mcp.json` in the project root (commit it, so everyone on the project gets the server):

```json title=".mcp.json"
{
  "mcpServers": {
    "spinajs-docs": {
      "type": "stdio",
      "command": "node",
      "args": ["${CLAUDE_PROJECT_DIR:-.}/node_modules/@spinajs/docs-mcp/bin/spinajs-docs-mcp.mjs"]
    }
  }
}
```

Claude Code asks once before it starts a project server. Check it with `/mcp`.

### VS Code

`.vscode/mcp.json`:

```json
{
  "servers": {
    "spinajs-docs": {
      "type": "stdio",
      "command": "node",
      "args": ["${workspaceFolder}/node_modules/@spinajs/docs-mcp/bin/spinajs-docs-mcp.mjs"]
    }
  }
}
```

VS Code's MCP reference calls `.vscode/mcp.json` its deprecated editor-managed format. It still forwards these servers to Copilot. New Copilot setups read `.mcp.json` in the workspace root, the file from the Claude Code step; that form is not yet tested with this server.

### Cursor

`.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "spinajs-docs": {
      "type": "stdio",
      "command": "node",
      "args": ["${workspaceFolder}/node_modules/@spinajs/docs-mcp/bin/spinajs-docs-mcp.mjs"]
    }
  }
}
```

### Without installing

```bash
claude mcp add --scope user spinajs-docs -- npx -y @spinajs/docs-mcp@4
# native Windows:
claude mcp add --scope user spinajs-docs -- cmd /c npx -y @spinajs/docs-mcp@4
```

This gives the newest 4.x docs in every project, which can be ahead of the version a project uses.

### Matching your SpinaJS version

At start the server reads the versions in your project's `node_modules/@spinajs/`. If their major.minor version differs from the docs, it logs a warning and tells the agent which `@spinajs/docs-mcp` version to install. Point it at another folder with `--project <dir>`.

### Code Mode and safety

`execute` runs the agent's JavaScript in QuickJS (WebAssembly) on a worker thread: no network, no file system, no environment variables, with CPU, memory, time and result-size limits. Turn it off with `--no-execute` or `DOCS_MCP_EXECUTE=off`.

### Citations

Every result names its source as a GitHub permalink at the commit the docs were released from, plus the docs site URL.

## Working on SpinaJS itself

In a checkout of the SpinaJS repository, use the repository's own server. It indexes your working tree and rebuilds when docs change: `node docs-platform/local/bin/spinajs-docs-mcp.mjs`. Setup is in `docs-platform/local/README.md` in the repository.
