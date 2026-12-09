import { describe, expect, it } from 'vitest';

import { packageInstructions } from '../../src/packaged/instructions.ts';

describe('packageInstructions', () => {
  it('names the docs version', () => {
    const text = packageInstructions('4.1.0', { kind: 'match', installed: '4.1.3', projectDir: '/sandbox/app' });
    expect(text).toContain('SpinaJS 4.1.0 documentation');
    expect(text).not.toContain('Warning');
  });

  it('tells the agent which docs to install on a mismatch', () => {
    const text = packageInstructions('4.0.3', { kind: 'mismatch', installed: '4.1.2', docs: '4.0.3', projectDir: '/sandbox/app' });
    expect(text).toContain('Warning: this project uses @spinajs 4.1.2');
    expect(text).toContain('npm install --save-dev @spinajs/docs-mcp@4.1.2');
  });
});
