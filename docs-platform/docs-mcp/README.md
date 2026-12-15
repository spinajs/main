# @spinajs/docs-mcp

The SpinaJS documentation as an [MCP](https://modelcontextprotocol.io) server for AI coding agents (Claude Code, VS Code, Cursor and other MCP clients). It runs on your machine, works offline, and serves the docs of one SpinaJS version: the package version is the framework version it documents.

| Tool | What it does |
| --- | --- |
| `search_docs` | Section search: `query`, `package?`, `limit?` |
| `get_page` | A page as Markdown (long pages come in parts) |
| `get_section` | One section with its subsections |
| `list_packages` | Every package with its page count |
| `execute` | Code Mode: JavaScript in a sandbox (QuickJS, no network, no files) against a `docs` API, for questions that span many pages |

Pages are also MCP resources (`docs://di/01-registering-services`).

## Install

Node 22.23.4 or later. Install the docs at the major.minor version of your `@spinajs/*` packages:

```bash
npm install --save-dev @spinajs/docs-mcp@~<major.minor of your @spinajs packages>
npx spinajs-docs-mcp --print-config
```

### Claude Code

`.mcp.json` in the project root:

```json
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

This serves the newest 4.x docs, which may be newer than your project.

## Version check

At start the server looks for `node_modules/@spinajs/*` in the project it is installed in (or `--project <dir>`, `CLAUDE_PROJECT_DIR`, the working directory). If the major.minor version differs from the docs, it logs a warning on stderr and tells the agent which version to install.

## Options

| Option | Meaning |
| --- | --- |
| `--project <dir>` | project to check the SpinaJS version against |
| `--http`, `--port <n>` | Streamable HTTP on 127.0.0.1 (default port 8790) instead of stdio |
| `--no-execute` | no Code Mode tool (or `DOCS_MCP_EXECUTE=off`) |
| `--print-config` | client snippets for this version |
| `--version` | the SpinaJS version these docs describe |

Results cite `GitHub: https://github.com/spinajs/main/blob/<release commit>/docs/...` permalinks, plus the docs site URL.

## Working on SpinaJS itself?

In a checkout of `spinajs/main`, use the repository's server instead. It indexes your working tree and follows your edits: `node docs-platform/local/bin/spinajs-docs-mcp.mjs` (see `docs-platform/local/README.md`).

## License

MIT
