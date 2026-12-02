import 'mocha';
import { expect } from 'chai';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Configuration, ConfigurationBranchResolver, ConfigurationSource } from '@spinajs/configuration-common';

import { FrameworkConfiguration } from '../src/configuration.js';
import { JsFileSource, JsonFileSource } from '../src/sources.js';

const write = (file: string, content: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

let configDir = '';

class DirJsonSource extends JsonFileSource {
  constructor() {
    super();
    this.CommonDirs = [configDir];
  }
}

class DirJsSource extends JsFileSource {
  constructor() {
    super();
    this.CommonDirs = [configDir];
  }
}

class FixedResolver extends ConfigurationBranchResolver {
  public static current: string | undefined;
  public readonly priority = 100;
  public current(): string | undefined {
    return FixedResolver.current;
  }
}

describe('configuration branches from config files', () => {
  const open: IContainer[] = [];
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'spinajs-branches-')));
    configDir = join(root, 'config');
    FixedResolver.current = undefined;
  });

  afterEach(async () => {
    for (const c of open.splice(0).reverse()) await c.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  async function boot(): Promise<Configuration> {
    const container = DI.RootContainer.child({ isolateSingletons: true });
    open.push(container);
    container.register({ ...process.env, APP_ENV: 'test' }).asValue('process.env');
    container.register(DirJsonSource).as(ConfigurationSource);
    container.register(DirJsSource).as(ConfigurationSource);
    container.register(FixedResolver).as(ConfigurationBranchResolver);
    container.register(FrameworkConfiguration).as(Configuration, { replace: true });
    return container.resolve<Configuration>(Configuration);
  }

  it('merges $branches of several files, of both formats and of the env suffix, like any other key', async () => {
    write(join(configDir, 'mail.json'), JSON.stringify({ mail: { from: 'noreply@app.test', retries: 3 } }));
    write(join(configDir, 'tenants.json'), JSON.stringify({ $branches: { 'tenant:acme': { mail: { from: 'hello@acme.test' } } } }));
    write(join(configDir, 'tenants.test.json'), JSON.stringify({ $branches: { 'tenant:acme': { mail: { retries: 7 } } } }));
    write(join(configDir, 'regions.cjs'), `module.exports = { $branches: { 'region:eu': { mail: { from: 'noreply@eu.app.test' } } } };`);
    const config = await boot();

    expect(config.get('mail')).to.deep.include({ from: 'noreply@app.test', retries: 3 });
    expect(config.get('$branches')).to.equal(undefined);
    FixedResolver.current = 'tenant:acme';
    expect(config.get('mail')).to.deep.include({ from: 'hello@acme.test', retries: 7 });
    FixedResolver.current = 'region:eu';
    expect(config.get('mail.from')).to.equal('noreply@eu.app.test');
  });
});
