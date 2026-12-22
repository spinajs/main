import 'mocha';
import { expect } from 'chai';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InvalidConfiguration, OptionsSchema, checkOptions } from '@spinajs/configuration';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';
import { fsNative, fsService, fsWrapper } from '@spinajs/fs';
import type { IFsLocalOptions } from '@spinajs/fs';
import { LOG, Log, LogLevel } from '@spinajs/log-common';
import type { ILogEntry } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import { DEFAULT_TENANT_PREFIX, fsTenant } from '../src/fs.js';
import type { IFsTenantOptions } from '../src/fs.js';

const root = join(tmpdir(), `spinajs-tenancy-fs-options-${process.pid}`);
const uploads = join(root, 'uploads');
const PASSWORD = 'pa55-never-shown';

const ENTRY: IFsTenantOptions = { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared' };

const GOOD_PREFIXES = ['${tenant}', '${tenant}/', 'by-tenant/${tenant}', '${tenant}-archive/', '.${tenant}/', 'a..b/${tenant}/', 'a/.b/${tenant}/c', 'a//${tenant}'];
const BAD_PREFIXES = ['', 'tenants/', '${tenant}/${tenant}/', '${tenant}${tenant}', '../${tenant}/', '/${tenant}/', 'a\\${tenant}/', 'a/./${tenant}/', '${tenant}/..', './${tenant}', '${tenant}/.', 'a\n/../${tenant}'];

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({
  type: 'object',
  required: ['password'],
  properties: { password: { type: 'string', maxLength: 5 }, prefix: { type: 'string', default: 'archive/${tenant}/' } },
})
class fsTenantVaulted extends fsTenant {}

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({ type: 'object', properties: { basePath: { type: 'string', default: join(uploads, 'vault') } } })
class fsTenantTestVault extends fsNative<IFsLocalOptions> {}

// Registered over fsNative by a test, as an application replaces a provider class.
@PerInstanceCheck()
@OptionsSchema({ type: 'object', properties: { basePath: { type: 'string', default: join(uploads, 'tenants', 'acme') } } })
class fsNativeReplacement extends fsNative<IFsLocalOptions> {}

@Injectable('fs')
@PerInstanceCheck()
class fsTenantTestPlain extends fsWrapper {}

@PerInstanceCheck()
class fsPlainReplacement extends fsTenant {}

class WarningLog extends Log {
  public static seen: ILogEntry[] = [];

  public trace(): void {}
  public debug(): void {}
  public info(): void {}
  public warn(): void {}
  public error(): void {}
  public fatal(): void {}
  public security(): void {}
  public success(): void {}
  public write(entry: ILogEntry): Promise<PromiseSettledResult<void>[]> {
    if (entry.Level === LogLevel.Warn) WarningLog.seen.push(entry);
    return Promise.resolve([]);
  }
}

// LOG is where the configuration writes its warnings.
function registerLog(container: IContainer): void {
  container.register(WarningLog).as(Log);
  container.register(() => new WarningLog()).asToken(LOG);
}

function refusal(options: Record<string, unknown>, type = fsTenant): InvalidConfiguration {
  try {
    checkOptions(type, options, 'fs.providers.3');
  } catch (err) {
    if (err instanceof InvalidConfiguration) return err;
    throw err;
  }
  throw new Error(`${JSON.stringify(options)} was accepted`);
}

const refusedKeys = (options: Record<string, unknown>): string[] => refusal(options).violations.map((v) => v.path);

async function bootError(entries: Array<Record<string, unknown>>, replace?: (container: IContainer) => unknown): Promise<unknown> {
  mkdirSync(uploads, { recursive: true });
  const shared = { service: 'fsNative', name: 'uploads-shared', basePath: uploads };
  try {
    const app = await createTestApp({
      config: { fs: { defaultProvider: 'uploads-shared', providers: [shared, ...entries] } },
      register: (container) => {
        registerLog(container);
        replace?.(container);
      },
      resolve: [fsService],
    });
    await app.dispose();
  } catch (err) {
    return err;
  }
  return new Error('the boot resolved');
}

describe('fsTenant: the options of an entry', function () {
  this.timeout(60000);

  after(() => rmSync(root, { recursive: true, force: true }));

  it('fills in the default prefix and leaves the entry as it was', () => {
    const entry = { ...ENTRY };
    expect(checkOptions(fsTenant, entry)).to.deep.equal({ ...ENTRY, prefix: DEFAULT_TENANT_PREFIX });
    expect(checkOptions(fsTenant, { ...ENTRY, prefix: undefined }).prefix).to.equal(DEFAULT_TENANT_PREFIX);
    expect(entry).to.deep.equal(ENTRY);
  });

  it('requires provider', () => {
    expect(refusedKeys({ service: 'fsTenant', name: 'uploads' })).to.deep.equal(['fs.providers.3.provider']);
    expect(refusedKeys({ ...ENTRY, provider: '' })).to.deep.equal(['fs.providers.3.provider']);
    expect(refusedKeys({ ...ENTRY, provider: null })).to.deep.equal(['fs.providers.3.provider']);
  });

  it('takes and refuses the prefixes that fsTenant itself takes and refuses', async () => {
    mkdirSync(uploads, { recursive: true });
    const shared = { service: 'fsNative', name: 'uploads-shared', basePath: uploads };
    const app = await createTestApp({
      config: { fs: { defaultProvider: 'uploads-shared', providers: [shared] } },
      register: registerLog,
      resolve: [fsService],
    });
    try {
      const built = (prefix: string) => DI.resolve(fsTenant, [{ ...ENTRY, name: `built-${prefix}`, prefix }]);
      for (const prefix of GOOD_PREFIXES) {
        expect(checkOptions(fsTenant, { ...ENTRY, prefix }).prefix, prefix).to.equal(prefix);
        await built(prefix);
      }
      for (const prefix of BAD_PREFIXES) {
        expect(refusedKeys({ ...ENTRY, prefix }), prefix).to.include('fs.providers.3.prefix');
        const error = await Promise.resolve(built(prefix)).then(() => undefined, (err: unknown) => err);
        expect(error, prefix).to.be.instanceOf(InvalidOption);
      }
    } finally {
      await app.dispose();
    }
    expect(refusedKeys({ ...ENTRY, prefix: null })).to.deep.equal(['fs.providers.3.prefix']);
  });

  it('refuses a dedicated option that names no provider for a tenant', () => {
    for (const dedicated of ['bucket', ['bucket'], null]) expect(refusedKeys({ ...ENTRY, dedicated }), JSON.stringify(dedicated)).to.deep.equal(['fs.providers.3.dedicated']);
    for (const name of ['', null, {}, ['bucket']]) expect(refusedKeys({ ...ENTRY, dedicated: { bigcorp: name } }), JSON.stringify(name)).to.deep.equal(['fs.providers.3.dedicated.bigcorp']);
    expect(refusal({ ...ENTRY, dedicated: { 'Big Corp': 'bucket' } }).message).to.match(/fs\.providers\.3\.dedicated/);
  });

  it('a subclass keeps the checks and adds an option of its own; the error holds no password', () => {
    expect(checkOptions(fsTenantVaulted, { ...ENTRY, password: 'short' })).to.deep.equal({ ...ENTRY, password: 'short', prefix: 'archive/${tenant}/' });
    const error = refusal({ ...ENTRY, prefix: '../${tenant}/', password: PASSWORD }, fsTenantVaulted);
    expect(error.violations.map((v) => v.path)).to.have.members(['fs.providers.3.prefix', 'fs.providers.3.password']);
    expect(JSON.stringify([error.message, error.violations])).to.not.contain(PASSWORD);
  });
});

describe('fsTenant: the boot checks read each entry as its instance gets it', function () {
  this.timeout(60000);

  after(() => rmSync(root, { recursive: true, force: true }));

  it('a dedicated provider named by a number, which the schema makes a string, is still one tenant’s own', async () => {
    const error = await bootError([
      { service: 'fsNative', name: '123', basePath: join(root, 'bucket') },
      { ...ENTRY, dedicated: { bigcorp: 123, megacorp: 123 } },
    ]);
    expect(error).to.be.instanceOf(InvalidOption);
    expect(String(error)).to.match(/dedicated\.megacorp names "123", which is dedicated to the tenant "bigcorp" too/);
  });

  it('a directory that the schema of a local provider fills in is compared with the holders', async () => {
    expect(fsTenantTestVault.prototype).to.be.instanceOf(fsNative);
    const error = await bootError([
      { service: 'fsTenantTestVault', name: 'vault' },
      { ...ENTRY, dedicated: { bigcorp: 'vault' } },
    ]);
    expect(error).to.be.instanceOf(InvalidOption);
    expect(String(error)).to.match(/fs "vault", dedicated to the tenant "bigcorp" \(directory ".+vault"\) are the same local directory or lie one inside the other/);
  });

  it("a class registered over fsNative is read by its own schema: its default directory lies in another tenant's files", async () => {
    const entries = [
      { service: 'fsNative', name: 'vault' },
      { ...ENTRY, dedicated: { bigcorp: 'vault' } },
    ];
    const error = await bootError(entries, (container) => container.register(fsNativeReplacement).as(fsNative));
    expect(error).to.be.instanceOf(InvalidOption);
    expect(String(error)).to.match(/fs "vault", dedicated to the tenant "bigcorp" \(directory ".+acme"\) are the same local directory or lie one inside the other/);
    expect(String(await bootError(entries))).to.contain('the boot resolved');
  });

  it('an fsTenant subclass registered over another provider class counts as a tenant provider', async () => {
    const entries = [{ ...ENTRY }, { service: 'fsTenantTestPlain', name: 'archive', provider: 'uploads-shared' }];
    const error = await bootError(entries, (container) => container.register(fsPlainReplacement).as(fsTenantTestPlain));
    expect(error).to.be.instanceOf(InvalidOption);
    expect(String(error)).to.contain('fs "archive" and fs "uploads" are tenant providers on the same backend ("uploads-shared")');
    expect(String(await bootError(entries))).to.contain('the boot resolved');
  });

  it('a bad entry of another tenant provider fails the boot', async () => {
    const error = await bootError([
      { ...ENTRY },
      { service: 'fsNative', name: 'docs-shared', basePath: join(root, 'docs') },
      { service: 'fsTenant', name: 'docs', provider: 'docs-shared', dedicated: 'bucket' },
    ]);
    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect(String(error)).to.contain('fs.providers.3.dedicated');
  });

  it('warns about no documented key, and about a misspelt one', async () => {
    const unknownKeys = async (entry: Record<string, unknown>): Promise<unknown[]> => {
      WarningLog.seen = [];
      const error = await bootError([{ service: 'fsNative', name: 'bigcorp-files', basePath: join(root, 'bigcorp') }, entry]);
      expect(String(error)).to.contain('the boot resolved');
      return WarningLog.seen.map((warning) => warning.Variables.path).filter((path) => path !== undefined);
    };
    expect(await unknownKeys({ ...ENTRY, prefix: '${tenant}', dedicated: { bigcorp: 'bigcorp-files' } })).to.deep.equal([]);
    expect(await unknownKeys({ ...ENTRY, dedicted: {} })).to.deep.equal(['fs.providers.2.dedicted']);
  });

  it('an entry that a later one of the same name replaces is not checked against its class', async () => {
    const error = await bootError([
      { ...ENTRY, dedicated: 'bucket' },
      { ...ENTRY },
    ]);
    expect(String(error)).to.contain('the boot resolved');
  });
});
