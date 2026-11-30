import 'mocha';
import { expect } from 'chai';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Configuration, ConfigurationBranchResolver, ConfigurationSource } from '@spinajs/configuration-common';

import { FrameworkConfiguration } from '../src/configuration.js';
import { InvalidConfiguration } from '../src/exception.js';
import { JsFileSource, JsonFileSource } from '../src/sources.js';

const write = (file: string, content: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

let configDir = '';
let packageDir = '';

class DirJsonSource extends JsonFileSource {
  constructor() {
    super();
    this.CommonDirs = [configDir];
  }
}

class PackageDirJsonSource extends JsonFileSource {
  constructor() {
    super();
    this.CommonDirs = [packageDir, configDir];
  }

  protected packageConfigDirs(): string[] {
    return [packageDir];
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

describe('configuration branch folders', () => {
  const open: IContainer[] = [];
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'spinajs-branch-folders-')));
    configDir = join(root, 'config');
    packageDir = join(root, 'package', 'config');
    FixedResolver.current = undefined;
    write(join(configDir, 'mail.json'), { mail: { from: 'noreply@app.test', retries: 3 } });
  });

  afterEach(async () => {
    for (const c of open.splice(0).reverse()) await c.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  async function boot(jsonSource: typeof JsonFileSource = DirJsonSource): Promise<Configuration> {
    const container = DI.RootContainer.child({ isolateSingletons: true });
    open.push(container);
    container.register({ ...process.env, APP_ENV: 'test' }).asValue('process.env');
    container.register(jsonSource).as(ConfigurationSource);
    container.register(DirJsSource).as(ConfigurationSource);
    container.register(FixedResolver).as(ConfigurationBranchResolver);
    container.register(FrameworkConfiguration).as(Configuration, { replace: true });
    return container.resolve<Configuration>(Configuration);
  }

  async function bootError(): Promise<unknown> {
    try {
      await boot();
    } catch (e) {
      return e;
    }
    return undefined;
  }

  it('reads branches/<kind>/<id>/ as the branch <kind>:<id>, at any depth below it, in both formats', async () => {
    write(join(configDir, 'branches', 'tenant', 'acme', 'mail.json'), { mail: { from: 'hello@acme.test' } });
    write(join(configDir, 'branches', 'tenant', 'acme', 'nested', 'limits.json'), { limits: { exports: 50 } });
    write(join(configDir, 'branches', 'region', 'eu', 'mail.cjs'), `module.exports = { mail: { from: 'noreply@eu.app.test' } };`);
    const config = await boot();

    FixedResolver.current = 'tenant:acme';
    expect(config.get('mail.from')).to.equal('hello@acme.test');
    expect(config.get('limits.exports')).to.equal(50);
    FixedResolver.current = 'region:eu';
    expect(config.get('mail.from')).to.equal('noreply@eu.app.test');
  });

  it('never reads a file in branches/ as a shared file', async () => {
    write(join(configDir, 'branches', 'tenant', 'acme', 'mail.json'), { mail: { from: 'hello@acme.test' }, extra: { only: 'acme' } });
    const config = await boot();

    expect(config.get('mail.from')).to.equal('noreply@app.test');
    expect(config.get('extra')).to.equal(undefined);
    expect(config.get('branches')).to.equal(undefined);
  });

  it('lets the env file of a branch folder win over its plain file, and a folder file win over an inline $branches key', async () => {
    write(join(configDir, 'tenants.json'), { $branches: { 'tenant:acme': { mail: { from: 'inline@acme.test', retries: 4 } } } });
    write(join(configDir, 'branches', 'tenant', 'acme', 'mail.json'), { mail: { from: 'folder@acme.test' } });
    write(join(configDir, 'branches', 'tenant', 'acme', 'mail.test.json'), { mail: { from: 'env@acme.test' } });
    write(join(configDir, 'branches', 'tenant', 'acme', 'mail.production.json'), { mail: { from: 'prod@acme.test' } });
    const config = await boot();

    FixedResolver.current = 'tenant:acme';
    expect(config.get('mail')).to.deep.include({ from: 'env@acme.test', retries: 4 });
  });

  it('fails the load on a file directly in branches/ or branches/<kind>/, naming the file', async () => {
    write(join(configDir, 'branches', 'tenant', 'mail.json'), { mail: { from: 'x@x.test' } });

    const error = await bootError();

    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect((error as Error).message).to.contain(join('branches', 'tenant', 'mail.json').replace(/\\/g, '/'));
  });

  it('fails the load on a file directly in branches/, naming the file', async () => {
    write(join(configDir, 'branches', 'mail.json'), { mail: { from: 'x@x.test' } });

    const error = await bootError();

    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect((error as Error).message).to.contain(join('branches', 'mail.json').replace(/\\/g, '/'));
  });

  it('reads branches/ of a package dir as shared files of the package layer, never as a branch', async () => {
    write(join(packageDir, 'branches', 'tenant', 'acme', 'mail.json'), { mail: { from: 'package@acme.test' }, limits: { exports: 7 } });
    write(join(configDir, 'branches', 'tenant', 'acme', 'limits.json'), { limits: { exports: 50 } });
    const config = await boot(PackageDirJsonSource);

    expect(config.get('mail.from')).to.equal('noreply@app.test');
    expect(config.get('limits.exports')).to.equal(7);
    FixedResolver.current = 'tenant:acme';
    expect(config.get('mail.from')).to.equal('noreply@app.test');
    expect(config.get('limits.exports')).to.equal(50);
  });

  it('reads a folder named other than branches exactly (Branches/) as an ordinary shared folder', async () => {
    write(join(configDir, 'Branches', 'tenant', 'acme', 'mail.json'), { mail: { from: 'upper@acme.test' }, extra: { upper: true } });
    const config = await boot();

    expect(config.get('extra.upper')).to.equal(true);
    expect(config.get('mail.from')).to.equal('noreply@app.test');
    FixedResolver.current = 'tenant:acme';
    expect(config.get('mail.from')).to.equal('noreply@app.test');
  });

  it('fails the load on an inline $branches that is no object, also beside a branch folder', async () => {
    write(join(configDir, 'tenants.json'), { $branches: 'x' });
    write(join(configDir, 'branches', 'tenant', 'acme', 'mail.json'), { mail: { from: 'folder@acme.test' } });

    const error = await bootError();

    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect((error as Error).message).to.contain('$branches');
  });

  it('refuses alone an inline branch that is no object, also beside its branch folder', async () => {
    write(join(configDir, 'tenants.json'), { $branches: { 'tenant:acme': 'x' } });
    write(join(configDir, 'branches', 'tenant', 'acme', 'mail.json'), { mail: { from: 'folder@acme.test' } });
    const config = await boot();

    FixedResolver.current = 'tenant:acme';
    expect(config.get('mail.from')).to.equal('noreply@app.test');
  });

  it('fails the load on a folder name that makes no valid branch name, naming it', async () => {
    write(join(configDir, 'branches', 'Tenant', 'acme', 'mail.json'), { mail: { from: 'x@acme.test' } });

    const error = await bootError();

    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect((error as Error).message).to.contain('Tenant:acme');
  });
});
