import 'mocha';
import { expect } from 'chai';
import { stub } from 'sinon';
import { join } from 'node:path';
import { createTestApp, disposeTestApps, testManifest, withManifest } from '@spinajs/testing';
import '@spinajs/log';
import { Cli } from '../src/index.js';

const logging = {
  logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
};

// A listing is cached per manifest, not per directory: an own manifest in 'off' mode keeps an earlier suite's listing out.
const manifest = testManifest({ root: process.cwd() });

const bootCli = async (argv: string[]) => {
  const app = await createTestApp({
    config: { ...logging, system: { dirs: { cli: [join(process.cwd(), 'test', 'commands-scan')] } } },
    register: (c) => {
      withManifest(manifest, 'off')(c);
      c.register(() => ['node', 'script.js', ...argv]).as('__cli_argv_provider__', { replace: true });
    },
  });
  return app.resolve(Cli);
};

describe('Scanned commands', function () {
  this.timeout(30_000);

  afterEach(() => disposeTestApps());

  it('lists each @Command class once, without helpers, undecorated bases or barrel re-exports', async () => {
    const cli = await bootCli(['--version']);

    expect((await cli.Commands).map((c) => c.name)).to.deep.equal(['ScanCommand']);
  });

  it('adds a command re-exported by a barrel to the program once', async () => {
    const write = stub(process.stdout, 'write').returns(true);
    try {
      await bootCli(['--help']);
    } finally {
      write.restore();
    }

    const help = write.args.map((a) => String(a[0])).join('');
    expect(help.match(/^\s+scan-cmd\b/gm)).to.have.length(1);
  });
});
