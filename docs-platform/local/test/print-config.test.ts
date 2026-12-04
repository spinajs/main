import { describe, expect, it } from 'vitest';

import { clientConfigText } from '../src/print-config.ts';

describe('clientConfigText', () => {
  const text = clientConfigText({ bin: 'C:\\repos\\main\\docs-platform\\local\\bin\\spinajs-docs-mcp.mjs', port: 8790 });

  it('prints the Claude Code commands with forward slashes', () => {
    expect(text).toContain('claude mcp add --scope local spinajs-docs -- node "C:/repos/main/docs-platform/local/bin/spinajs-docs-mcp.mjs"');
    expect(text).toContain('claude mcp add --transport http spinajs-docs http://127.0.0.1:8790/mcp');
  });

  it('prints project files for Claude Code, VS Code and Cursor with repository-relative paths', () => {
    expect(text).toContain('"${CLAUDE_PROJECT_DIR:-.}/docs-platform/local/bin/spinajs-docs-mcp.mjs"');
    expect(text).toContain('"servers": {');
    expect(text).toContain('"${workspaceFolder}/docs-platform/local/bin/spinajs-docs-mcp.mjs"');
    expect(text.match(/"mcpServers": \{/g)).toHaveLength(2);
  });
});
