import { describe, expect, it } from 'vitest';

import { smokeTargets } from '../src/smoke.ts';

describe('smokeTargets', () => {
  it('runs npx with the tarball as --package and the bin by name', () => {
    const tarball = '/sandbox/spinajs-docs-mcp-4.1.0.tgz';
    const npx = smokeTargets('/sandbox/app', tarball).find((target) => target.label === 'npx');
    expect(npx?.args.slice(-4)).toEqual(['-y', '--package', tarball, 'spinajs-docs-mcp']);
  });
});
