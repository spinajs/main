import 'mocha';
import { expect } from 'chai';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { checkOptions, Configuration, ConfigVar, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { Class, ContainerSnapshot, DI, Injectable, NewInstance, PerInstanceCheck } from '@spinajs/di';
import { ILogEntry, LOG, Log } from '@spinajs/log-common';
import { SilentLog, TestConfiguration, tempOptions } from './common.js';
import { CronTempCleanupStrategy, fs, FsBootstrapper, fsNative, fsReadOnly, fsService, fsTemp, IFsLocalOptions, MaxAgeTempCleanupStrategy, publishedFs, TempCleanupStrategy } from '../src/index.js';

const SECRET = 'hunter2-secret';

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({ type: 'object', required: ['urlSecret'], properties: { urlSecret: { type: 'string', minLength: 20 }, ttl: { type: 'integer', default: 900 } } })
class fsSignedLinks extends fsNative<IFsLocalOptions & { urlSecret: string; ttl: number }> {}

@PerInstanceCheck()
@OptionsSchema({ type: 'object', required: ['region'], properties: { region: { type: 'string' }, replicas: { type: 'integer', default: 2 } } })
class fsRegionDisk extends fsNative<IFsLocalOptions & { region: string; replicas: number }> {}

@Injectable(TempCleanupStrategy)
@NewInstance()
class QuotaStrategy extends MaxAgeTempCleanupStrategy {}

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({ type: 'object', properties: { maxTotalSize: { type: 'integer', default: 1024 }, cleanupStrategy: { type: 'string', default: QuotaStrategy.name }, cleanupInterval: { type: 'integer', default: 60000 } } })
class fsQuotaTemp extends fsTemp {}

class OptionsConfiguration extends TestConfiguration {
  public override async resolve(): Promise<void> {
    await super.resolve();
    this.Config.fs = { defaultProvider: 'disk', providers: [] };
  }
}

class RecordingLog extends SilentLog {
  public readonly entries: ILogEntry[] = [];
  public readonly warnings: unknown[][] = [];

  public override warn(...args: unknown[]): void {
    this.warnings.push(args);
  }

  public override write(entry: ILogEntry): Promise<PromiseSettledResult<void>[]> {
    this.entries.push(entry);
    return Promise.resolve([]);
  }
}

function refusal(action: () => unknown): InvalidConfiguration {
  try {
    action();
  } catch (e) {
    if (e instanceof InvalidConfiguration) return e;
    throw e;
  }
  throw new Error('the options were accepted');
}

const pathsOf = (error: InvalidConfiguration): string[] => error.violations.map((v) => v.path);

const refusedKeys = (type: Class<unknown>, entry: object): string[] => pathsOf(refusal(() => checkOptions(type, entry, 'fs.providers.0')));

describe('fs provider options schemas', () => {
  let before: ContainerSnapshot;
  let log: RecordingLog;

  beforeEach(async () => {
    before = DI.snapshot();
    log = new RecordingLog();
    DI.register(() => log).asToken(LOG);
    DI.register(SilentLog).as(Log);
    DI.uncache(Configuration);
    DI.uncache(fsService);
    DI.register(OptionsConfiguration).as(Configuration);
    await DI.resolve(Configuration);
  });

  afterEach(async () => {
    await DI.restore(before);
  });

  // Written by checkOptions() for a key no schema declares.
  const unknownKeys = (): unknown[] => log.entries.filter((entry) => 'path' in entry.Variables).map(({ Variables: { path, service, entry, suggestion } }) => ({ path, service, entry, suggestion }));

  describe('fsTemp', () => {
    it('defaults the cleanup options', () => {
      expect(tempOptions({ name: 'tmp', provider: 'disk' })).to.deep.equal({
        name: 'tmp',
        provider: 'disk',
        cleanup: false,
        cleanupStrategy: MaxAgeTempCleanupStrategy.name,
        cleanupInterval: 600000,
        maxFileAge: 3600,
      });
    });

    it('takes numbers and flags as an environment variable gives them', () => {
      const entry = { name: 'tmp', provider: 'disk', cleanup: 'false', cleanupInterval: '5000', maxFileAge: '0.5' };
      expect(checkOptions(fsTemp, entry)).to.include({ cleanup: false, cleanupInterval: 5000, maxFileAge: 0.5 });
      expect(checkOptions(fsTemp, { ...entry, cleanupInterval: undefined })).to.include({ cleanupInterval: 600000 });
    });

    it('requires a backend', () => {
      expect(refusedKeys(fsTemp, { name: 'tmp' })).to.deep.equal(['fs.providers.0.provider']);
      expect(refusedKeys(fsTemp, { name: 'tmp', provider: '' })).to.deep.equal(['fs.providers.0.provider']);
    });

    it('takes the ends of the ranges and refuses what lies outside', () => {
      const base = { name: 'tmp', provider: 'disk' };
      for (const good of [{ cleanupInterval: 1 }, { cleanupInterval: 2147483647 }, { maxFileAge: 0 }]) expect(checkOptions(fsTemp, { ...base, ...good })).to.include(good);
      for (const [key, value] of [
        ['cleanupInterval', 0],
        ['cleanupInterval', 1.5],
        ['cleanupInterval', 2147483648],
        ['cleanupInterval', null],
        ['maxFileAge', -1],
        ['maxFileAge', null],
        ['cleanup', 'yes'],
        ['cleanupStrategy', ''],
        ['cleanupCronExpression', ''],
      ] as const) {
        expect(refusedKeys(fsTemp, { ...base, [key]: value }), `${key}: ${String(value)}`).to.deep.equal([`fs.providers.0.${key}`]);
      }
    });

    it('lets a subclass declare the options and the defaults of its strategy', () => {
      const options = checkOptions(fsQuotaTemp, { name: 'tmp', provider: 'disk', maxTotalSize: '2048' });
      expect(options).to.include({ maxTotalSize: 2048, cleanupStrategy: 'QuotaStrategy', cleanupInterval: 60000, maxFileAge: 3600 });
      expect(unknownKeys()).to.deep.equal([]);
    });
  });

  describe('fsNative and fsReadOnly', () => {
    it('leaves an entry without a basePath without one', () => {
      expect(checkOptions(fsNative, { service: 'fsNative', name: 'disk' })).to.deep.equal({ service: 'fsNative', name: 'disk' });
      expect(checkOptions(fsNative, { name: 'disk', basePath: undefined })).to.include({ basePath: undefined });
    });

    it('refuses an empty or null basePath, and fsReadOnly without a backend', () => {
      expect(refusedKeys(fsNative, { name: 'disk', basePath: '' })).to.deep.equal(['fs.providers.0.basePath']);
      expect(refusedKeys(fsNative, { name: 'disk', basePath: null })).to.deep.equal(['fs.providers.0.basePath']);
      expect(refusedKeys(fsReadOnly, { name: 'view' })).to.deep.equal(['fs.providers.0.provider']);
    });

    it('checks the own options of a subclass, and never repeats a secret', () => {
      expect(checkOptions(fsSignedLinks, { name: 'links', basePath: './x', urlSecret: `${SECRET}-long-enough` })).to.include({ ttl: 900 });

      const error = refusal(() => checkOptions(fsSignedLinks, { name: 'links', basePath: '', urlSecret: SECRET }, 'fs.providers.3'));
      expect(pathsOf(error)).to.have.members(['fs.providers.3.basePath', 'fs.providers.3.urlSecret']);
      expect(error.message).to.include('entry links, class fsSignedLinks');
      expect(error.message).to.not.include(SECRET);
    });
  });

  it('warns about an undeclared key, and about none a shipped or documented entry holds', () => {
    checkOptions(fsNative, { service: 'fsNative', name: 'disk', basePath: './data', provider: 'other' });
    checkOptions(fsReadOnly, { service: 'fsReadOnly', name: 'view', provider: 'disk' });
    checkOptions(fsTemp, {
      service: 'fsTemp',
      name: 'tmp',
      provider: 'disk',
      cleanup: true,
      cleanupStrategy: 'CronTempCleanupStrategy',
      cleanupCronExpression: '0 0 * * * *',
      cleanupInterval: 3600 * 1000,
      maxFileAge: 24 * 3600,
    });
    expect(unknownKeys()).to.deep.equal([]);

    checkOptions(fsNative, { service: 'fsNative', name: 'disk', basepath: './data' }, 'fs.providers.0');
    expect(unknownKeys()).to.deep.equal([{ path: 'fs.providers.0.basepath', service: 'fsNative', entry: 'disk', suggestion: 'basePath' }]);
  });

  it('CronTempCleanupStrategy warns about an interval that was set, not about the default', async () => {
    const strategy = await DI.resolve(CronTempCleanupStrategy);
    Object.defineProperty(strategy, 'Logger', { value: log });
    const cron = { name: 'tmp', provider: 'disk', cleanupCronExpression: '0 0 3 * * *' };

    try {
      strategy.start({} as fs, tempOptions(cron));
      expect(log.warnings).to.have.length(0);

      strategy.start({} as fs, tempOptions({ ...cron, cleanupInterval: 5000 }));
      expect(log.warnings).to.have.length(1);
    } finally {
      strategy.stop();
    }
  });

  describe('fsService', () => {
    let root: string;

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'spinajs-fs-options-'));
    });

    afterEach(async () => {
      await DI.get(fsService)?.dispose();
      await rm(root, { recursive: true, force: true });
    });

    async function boot(providers: object[]): Promise<Configuration> {
      const configuration = await DI.resolve(Configuration);
      configuration.set('fs', { defaultProvider: 'disk', providers });
      DI.resolve(FsBootstrapper).bootstrap();
      await DI.resolve(fsService);
      return configuration;
    }

    it('gives a provider checked options with lazy values read, and leaves the configuration as it was', async () => {
      const basePath = relative(process.cwd(), root);
      const disk = { service: 'fsNative', name: 'disk', basePath };
      const temp = { service: 'fsTemp', name: 'tmp', provider: 'disk', maxFileAge: new ConfigVar(() => '120') };
      const configuration = await boot([temp, disk]);

      expect((publishedFs('tmp') as fsTemp).Options).to.deep.equal({
        service: 'fsTemp',
        name: 'tmp',
        provider: 'disk',
        cleanup: false,
        cleanupStrategy: 'MaxAgeTempCleanupStrategy',
        cleanupInterval: 600000,
        maxFileAge: 120,
      });
      expect((publishedFs('disk') as fsNative<IFsLocalOptions>).Options.basePath).to.equal(root);
      expect(configuration.get('fs.providers.1.basePath')).to.equal(basePath);
      expect(disk).to.deep.equal({ service: 'fsNative', name: 'disk', basePath });
      expect(Object.keys(temp)).to.deep.equal(['service', 'name', 'provider', 'maxFileAge']);
    });

    async function refusedBoot(providers: object[]): Promise<InvalidConfiguration> {
      const error: unknown = await boot(providers).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).to.be.instanceOf(InvalidConfiguration);
      return error as InvalidConfiguration;
    }

    it('names the place of the entry in the configuration, whatever the order of creation', async () => {
      const error = await refusedBoot([
        { service: 'fsTemp', name: 'tmp', provider: 'disk', maxFileAge: 'soon' },
        { service: 'fsNative', name: 'disk', basePath: root },
      ]);
      expect(pathsOf(error)).to.deep.equal(['fs.providers.0.maxFileAge']);
      expect(error.message).to.include('entry tmp, class fsTemp');
      expect(error.message).to.not.include('soon');
    });

    it('names the last of the entries that share a name', async () => {
      const error = await refusedBoot([
        { service: 'fsNative', name: 'disk', basePath: root },
        { service: 'fsNative', name: 'other', basePath: root },
        { service: 'fsNative', name: 'disk', basePath: '' },
      ]);
      expect(pathsOf(error)).to.deep.equal(['fs.providers.2.basePath']);
    });

    it('checks an entry against the class registered over the one it names', async () => {
      DI.register(fsRegionDisk).as(fsNative);
      const disk = { service: 'fsNative', name: 'disk', basePath: root };

      const error = await refusedBoot([disk]);
      expect(pathsOf(error)).to.deep.equal(['fs.providers.0.region']);
      expect(error.message).to.include('entry disk, class fsRegionDisk');

      await boot([{ ...disk, region: 'eu' }]);
      const published = publishedFs('disk');
      expect(published).to.be.instanceOf(fsRegionDisk);
      expect((published as fsRegionDisk).Options).to.include({ region: 'eu', replicas: 2 });
      expect(unknownKeys()).to.deep.equal([]);
    });

    it('does not check an entry that a later one of the same name replaces', async () => {
      await boot([
        { service: 'fsNative', name: 'disk', basePath: '' },
        { service: 'fsNative', name: 'disk', basePath: root },
      ]);
      expect(publishedFs('disk')?.BasePath).to.equal(root);
    });
  });
});
