import { describe, expect, it } from 'vitest';

import { parseCliArgs } from '../../src/args.ts';
import { executeEnabled } from '../../src/execute/options.ts';

describe('executeEnabled', () => {
  it('is on by default', () => {
    expect(executeEnabled(undefined, {})).toBe(true);
  });

  it('is switched off by the environment', () => {
    for (const value of ['off', 'OFF', '0', 'false']) expect(executeEnabled(undefined, { DOCS_MCP_EXECUTE: value })).toBe(false);
    expect(executeEnabled(undefined, { DOCS_MCP_EXECUTE: 'on' })).toBe(true);
  });

  it('lets the command-line flag win over the environment', () => {
    expect(executeEnabled(false, { DOCS_MCP_EXECUTE: 'on' })).toBe(false);
    expect(executeEnabled(true, { DOCS_MCP_EXECUTE: 'off' })).toBe(true);
  });

  it('reads --execute and --no-execute from the command line', () => {
    expect(parseCliArgs([], {}).execute).toBeUndefined();
    expect(parseCliArgs(['--execute'], {}).execute).toBe(true);
    expect(parseCliArgs(['--no-execute'], {}).execute).toBe(false);
  });
});
