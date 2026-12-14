export const PUBLISHED_BIN = 'node_modules/@spinajs/docs-mcp/bin/spinajs-docs-mcp.mjs';

const json = (value: unknown): string => JSON.stringify(value, null, 2);

export function packageConfigText(version: string): string {
  const major = /^\d+/.exec(version)?.[0] ?? 'latest';
  // The ${...} placeholders are expanded by the clients, not by this program.
  const bin = (root: string): string[] => [`${root}/${PUBLISHED_BIN}`];
  return [
    '# Install the docs next to your SpinaJS packages (use the version of your @spinajs/* dependencies):',
    `npm install --save-dev @spinajs/docs-mcp@${version}`,
    '',
    '# Claude Code, .mcp.json in the project root:',
    json({ mcpServers: { 'spinajs-docs': { type: 'stdio', command: 'node', args: bin('${CLAUDE_PROJECT_DIR:-.}') } } }),
    '',
    '# VS Code, .vscode/mcp.json:',
    json({ servers: { 'spinajs-docs': { type: 'stdio', command: 'node', args: bin('${workspaceFolder}') } } }),
    '',
    '# Cursor, .cursor/mcp.json:',
    json({ mcpServers: { 'spinajs-docs': { type: 'stdio', command: 'node', args: bin('${workspaceFolder}') } } }),
    '',
    `# Without installing (newest ${major}.x docs), Claude Code in every project:`,
    `claude mcp add --scope user spinajs-docs -- npx -y @spinajs/docs-mcp@${major}`,
    '# Native Windows:',
    `claude mcp add --scope user spinajs-docs -- cmd /c npx -y @spinajs/docs-mcp@${major}`,
  ].join('\n');
}
