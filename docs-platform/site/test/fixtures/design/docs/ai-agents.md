# Using the docs with AI agents

The SpinaJS documentation is published in three forms that coding agents (Claude Code, VS Code Copilot, Cursor and others) can read directly. For the MCP server, run `npm install --save-dev @spinajs/docs-mcp` and add `.mcp.json` to your project.

## MCP server

`@spinajs/docs-mcp` runs on your machine and works offline.

`.mcp.json` in the project root:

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
