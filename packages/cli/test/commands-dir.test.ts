import 'mocha';
import { expect } from 'chai';
import { join } from 'node:path';
import { createTestApp, disposeTestApps, testManifest, withManifest } from '@spinajs/testing';
import '@spinajs/log';
import { Cli } from '../src/index.js';
import { CliCommand } from '../src/interfaces.js';

/** `Commands` keeps only the `@Command` classes; the scan's own list shows everything the directory exports. */
class ListingCli extends Cli {
  public get Everything() {
    return this.Listed;
  }
}

const isCommandClass = (type: unknown) => typeof type === 'function' && type.prototype instanceof CliCommand;

// A listing is cached per manifest, not per directory: an own manifest in 'off' mode keeps an earlier suite's listing out.
const manifest = testManifest({ root: process.cwd() });

const logging = {
  logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
};

// The compiler's manifest lists only command classes; a directory scan lists every exported class or plain
// function, so a helper exported from the commands directory makes the two disagree.
describe('Built-in commands directory', function () {
  this.timeout(30_000);

  after(() => disposeTestApps());

  it('a directory scan lists only command classes', async () => {
    const app = await createTestApp({
      config: { ...logging, system: { dirs: { cli: [join(process.cwd(), 'src', 'cli')] } } },
      register: (c) => {
        withManifest(manifest, 'off')(c);
        c.register(() => ['node', 'script.js', '--version']).as('__cli_argv_provider__', { replace: true });
      },
    });
    const listed = await (await app.resolve(ListingCli)).Everything;

    expect(listed).to.not.be.empty;
    expect(listed.filter((c) => !isCommandClass(c.type)).map((c) => c.name)).to.deep.equal([]);
  });
});
