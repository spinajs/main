import { describe, expect, it } from 'vitest';

import { PUBLISHED_BIN, packageConfigText } from '../../src/packaged/print-config.ts';

describe('packageConfigText', () => {
  const text = packageConfigText('4.1.0');

  it('pins the install to the running version', () => {
    expect(text).toContain('npm install --save-dev @spinajs/docs-mcp@4.1.0');
  });

  it('starts the installed bin with node for Claude Code, VS Code and Cursor', () => {
    expect(text).toContain(`"\${CLAUDE_PROJECT_DIR:-.}/${PUBLISHED_BIN}"`);
    expect(text).toContain(`"\${workspaceFolder}/${PUBLISHED_BIN}"`);
    expect(text).toContain('"servers"');
    expect(text).toContain('"mcpServers"');
  });

  it('marks every client block as a stdio server', () => {
    expect(text.match(/"type": "stdio"/g)).toHaveLength(3);
  });

  it('offers npx on the major version, with the Windows wrapper', () => {
    expect(text).toContain('claude mcp add --scope user spinajs-docs -- npx -y @spinajs/docs-mcp@4');
    expect(text).toContain('claude mcp add --scope user spinajs-docs -- cmd /c npx -y @spinajs/docs-mcp@4');
  });
});
