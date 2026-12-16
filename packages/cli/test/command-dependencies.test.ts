import { join, normalize, resolve } from 'path';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { createTestApp, disposeTestApps, testManifest, withManifest } from '@spinajs/testing';
import '@spinajs/log';
import { Cli, CliCommandHook } from '../src/index.js';
import type { CliHookCommand } from '../src/index.js';
import { order } from './commands-deps/order.js';

const commands = resolve(normalize(join(process.cwd(), 'test', 'commands-deps')));
let recording = false;

const logging = {
  logger: {
    targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '${message}' }],
    rules: [{ name: '*', level: 'trace', target: 'Empty' }],
  },
};

class DepsConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set(['system', 'dirs', 'cli'], [commands]);
  }

  protected onLoad() {
    return { ...logging, system: { dirs: { cli: [commands] } } };
  }
}

class RecordingHook extends CliCommandHook {
  public async aroundExecute<T>(_command: CliHookCommand, next: () => Promise<T>): Promise<T> {
    if (recording) order.push('hook');
    return next();
  }
}

DI.register(RecordingHook).as(CliCommandHook);

const ownListing = testManifest();

async function run(argv: string[]): Promise<unknown> {
  await disposeTestApps();
  DI.clearCache();
  const app = await createTestApp({
    configuration: DepsConf,
    bootstrap: false,
    register: (c) => {
      withManifest(ownListing, 'off')(c);
      c.register(() => ['node', 'script.js', ...argv]).as('__cli_argv_provider__');
    },
  });
  return app.resolve(Cli).then(
    () => 'ran',
    (err: unknown) => err,
  );
}

describe('@Command dependencies', function () {
  this.timeout(20000);

  beforeEach(() => {
    DI.setESMModuleSupport();
    order.length = 0;
    recording = true;
  });

  afterEach(async () => {
    recording = false;
    await disposeTestApps();
  });

  it('resolves the dependencies before the command and before any hook', async () => {
    expect(await run(['deps-cmd'])).to.eq('ran');
    expect(order).to.deep.eq(['dependency', 'command', 'hook', 'execute']);
  });

  it('resolves no dependency of a command that is not run', async () => {
    expect(await run(['plain-cmd'])).to.eq('ran');
    expect(order).to.deep.eq(['hook', 'plain']);
  });

  it('fails the run before the command when a dependency cannot be resolved', async () => {
    const outcome = await run(['failing-deps-cmd']);
    expect(outcome).to.be.instanceOf(Error);
    expect((outcome as Error).message).to.eq('dependency failed');
    expect(order).to.deep.eq([]);
  });
});
