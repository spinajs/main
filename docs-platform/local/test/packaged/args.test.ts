import { describe, expect, it } from 'vitest';

import { DEFAULT_HTTP_PORT } from '../../src/args.ts';
import { parsePackageArgs } from '../../src/packaged/args.ts';

describe('parsePackageArgs', () => {
  it('defaults to stdio, execute decided by the environment', () => {
    expect(parsePackageArgs([])).toEqual({
      http: false,
      port: DEFAULT_HTTP_PORT,
      project: undefined,
      execute: undefined,
      printConfig: false,
      help: false,
      version: false,
    });
  });

  it('reads http, port, project and the execute switches', () => {
    const options = parsePackageArgs(['--http', '--port', '0', '--project', '/sandbox/app', '--no-execute']);
    expect(options).toMatchObject({ http: true, port: 0, project: '/sandbox/app', execute: false });
  });

  it('points checkout-only flags at the repository bin', () => {
    expect(() => parsePackageArgs(['--repo', '.'])).toThrow(/--repo works only in a spinajs\/main checkout: node docs-platform\/local\/bin\/spinajs-docs-mcp\.mjs/);
    expect(() => parsePackageArgs(['--index=x.json'])).toThrow(/--index works only in a spinajs\/main checkout/);
    expect(() => parsePackageArgs(['--no-watch'])).toThrow(/--no-watch works only/);
  });

  it('rejects unknown flags', () => {
    expect(() => parsePackageArgs(['--nope'])).toThrow(/nope/);
  });
});
