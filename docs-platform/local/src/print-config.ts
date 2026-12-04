import { join } from 'node:path';

import { LOCAL_WORKSPACE_ROOT } from './repo.ts';

export const SERVER_BIN_PATH = join(LOCAL_WORKSPACE_ROOT, 'bin', 'spinajs-docs-mcp.mjs');
export const REPO_RELATIVE_BIN = 'docs-platform/local/bin/spinajs-docs-mcp.mjs';

const json = (value: unknown): string => JSON.stringify(value, null, 2);

export function clientConfigText(input: { bin: string; port: number }): string {
  const bin = input.bin.replaceAll('\\', '/');
  // The ${...} placeholders are expanded by the clients, not by this program.
  const args = (root: string): string[] => [`${root}/${REPO_RELATIVE_BIN}`];
  return [
    '# Claude Code, this repository only (local scope, stored in ~/.claude.json):',
    `claude mcp add --scope local spinajs-docs -- node "${bin}"`,
    '',
    '# Claude Code, against a server you started with --http:',
    `claude mcp add --transport http spinajs-docs http://127.0.0.1:${String(input.port)}/mcp`,
    '',
    '# .mcp.json in the repository root (Claude Code project scope; VS Code Copilot reads it too):',
    json({ mcpServers: { 'spinajs-docs': { type: 'stdio', command: 'node', args: args('${CLAUDE_PROJECT_DIR:-.}') } } }),
    '',
    '# VS Code, .vscode/mcp.json:',
    json({ servers: { 'spinajs-docs': { type: 'stdio', command: 'node', args: args('${workspaceFolder}') } } }),
    '',
    '# Cursor, .cursor/mcp.json:',
    json({ mcpServers: { 'spinajs-docs': { command: 'node', args: args('${workspaceFolder}') } } }),
  ].join('\n');
}
