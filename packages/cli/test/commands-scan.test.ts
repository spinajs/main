import 'mocha';
import { expect } from 'chai';
import { spy, stub } from 'sinon';
import { join } from 'node:path';
import type { Log } from '@spinajs/log-common';
import { createTestApp, disposeTestApps, testManifest, withManifest } from '@spinajs/testing';
import '@spinajs/log';
import { Cli } from '../src/index.js';

const logging = {
  logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
};

// A listing is cached per manifest, not per directory: an own manifest in 'off' mode keeps an earlier suite's listing out.
const manifest = testManifest({ root: process.cwd() });

const boot = async (argv: string[]) => {
  const app = await createTestApp({
    config: { ...logging, system: { dirs: { cli: [join(process.cwd(), 'test', 'commands-scan')] } } },
    register: (c) => {
      withManifest(manifest, 'off')(c);
      c.register(() => ['node', 'script.js', ...argv]).as('__cli_argv_provider__', { replace: true });
    },
  });
  return app.resolve(Cli);
};

/** Runs the Cli with stdout captured; what it printed comes back with it. */
const bootCli = async (argv: string[]) => {
  const write = stub(process.stdout, 'write').returns(true);
  try {
    const cli = await boot(argv);
    return { cli, printed: write.args.map((a) => String(a[0])).join('') };
  } finally {
    write.restore();
  }
};

describe('Scanned commands', function () {
  this.timeout(30_000);

  afterEach(() => disposeTestApps());

  it('lists each @Command class once, under its own name, without helpers, undecorated bases or re-exports', async () => {
    const { cli } = await bootCli(['--version']);

    expect((await cli.Commands).map((c) => c.name)).to.deep.equal(['ScanCommand']);
  });

  it('adds a command re-exported by a barrel to the program once', async () => {
    const { printed } = await bootCli(['--help']);

    expect(printed.match(/^\s+scan-cmd\b/gm)).to.have.length(1);
  });

  it('warns once about an undecorated CliCommand subclass, also when a barrel re-exports it, and never about a command', async () => {
    const warn = spy();
    const log = { warn, info: () => undefined, error: () => undefined, trace: () => undefined, debug: () => undefined, success: () => undefined };
    const getter = stub(Cli.prototype as unknown as { Log: Log }, 'Log').get(() => log);
    try {
      await bootCli(['--version']);
    } finally {
      getter.restore();
    }

    const unmarked = warn.args.filter((a) => String(a[1]).includes('is not marked as command')).map((a) => (a[0] as { command: string }).command);
    expect(unmarked).to.deep.equal(['ScanBaseCommand']);
  });
});
