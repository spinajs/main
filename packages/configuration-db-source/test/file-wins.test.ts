import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { DI, IContainer } from '@spinajs/di';
import { ConfigLayers, Configuration, ConfigurationSource, ConfigVarProtocol, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from '@spinajs/configuration';
import { InternalLogger } from '@spinajs/internal-logger';
import { Orm, OrmDriver } from '@spinajs/orm';
import { testHost } from '@spinajs/authz-testing';

import { ConfiguratioDbSource, DbConfig, DbConfigSourceBotstrapper, DbConfigValueConverter } from '../src/index.js';
import { asSystem, bootDb, DbHandle } from './support/db.js';

const FILE = {
  db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }] },
  winSmtp: { host: 'file', password: 'file' },
  winLimits: { daily: 5 },
  winFree: { title: 'file' },
  winRef: { smtp: 'account://prod' },
  winEmpty: { smtp: null, tls: false },
};

class AccountProtocol extends ConfigVarProtocol {
  public get Protocol() {
    return 'account://';
  }

  public getVar(path: string): Promise<object> {
    return Promise.resolve({ user: path, password: 'file' });
  }
}

class FileWinsEntries extends ConfiguratioDbSource {
  public async read(configuration: Configuration, driver: OrmDriver): Promise<IConfigLike> {
    this.Configuration = configuration;
    this.Connection = driver;
    this.Options = { connection: 'default', table: 'configuration' };
    return await this.LoadEntries();
  }
}

class FileLikeSource extends ConfigurationSource {
  constructor(private listed: string | string[]) {
    super();
  }

  public get Order() {
    return 1;
  }

  public LoadLayers(): Promise<ConfigLayers> {
    return Promise.resolve({ packages: { winSmtp: { port: 25 } }, app: { ...structuredClone(FILE), configuration_db_source: { fileWins: this.listed } } });
  }

  public Load(): Promise<IConfigLike> {
    return Promise.reject(new Error('the boot loads the layers'));
  }
}

const row = (Slug: string, Value: string, more: object = {}) => ({ Slug, Value, Group: 'test', Type: 'string' as const, Watch: true, Exposed: true, ...more });

describe('configuration_db_source.fileWins', function () {
  this.timeout(10000);

  let db: DbHandle;
  const children: IContainer[] = [];

  before(async () => {
    await testHost.installHost();
    db = await bootDb((path, value) => testHost.config().set([...path], value));
  });

  afterEach(async () => {
    sinon.restore();
    for (const c of children.splice(0)) await c.dispose();
    await asSystem(() => DbConfig.destroy().where('Group', 'test'));
  });

  after(async () => {
    await db.dispose();
    testHost.config().reset();
    await testHost.uninstallHost();
  });

  async function boot(listed: string | string[], rows: ReturnType<typeof row>[], onLoad: unknown = null) {
    for (const r of rows) await asSystem(() => DbConfig.insert(r));

    const child = DI.child();
    children.push(child);
    child.register(AccountProtocol).as(ConfigVarProtocol);
    child
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [new FileLikeSource(listed), this.Container.resolve(ConfiguratioDbSource)];
          }

          protected onLoad(): unknown {
            return onLoad;
          }
        },
      )
      .as(Configuration);

    const warn = sinon.stub(InternalLogger, 'warn');
    const config = await child.resolve(Configuration);
    const ignored = () => warn.getCalls().filter((c) => c.args[2] === 'configuration-db-source').map((c) => (c.args[0] as unknown as { slug: string }).slug);

    const bootstrapper = new DbConfigSourceBotstrapper();
    const internals = bootstrapper as unknown as { Converter: DbConfigValueConverter; configuration: Configuration };
    internals.Converter = await DI.resolve(DbConfigValueConverter);
    internals.configuration = config;
    return { config, ignored, poll: () => bootstrapper.refreshWatched() };
  }

  const change = (slug: string, value: string) => asSystem(() => DbConfig.update({ Value: value }).where('Slug', slug));

  it('keeps the file value of a listed path at the start and in the poll, and warns once', async () => {
    const { config, ignored, poll } = await boot(['winSmtp.host'], [row('winSmtp.host', 'panel'), row('winSmtp.password', 'panel')]);

    expect(config.get('winSmtp.host')).to.equal('file');
    expect(config.get('winSmtp.password')).to.equal('panel');

    await change('winSmtp.host', 'panel again');
    await change('winSmtp.password', 'panel again');
    await poll();
    await poll();

    expect(config.get('winSmtp.host')).to.equal('file');
    expect(config.get('winSmtp.password')).to.equal('panel again');
    expect(ignored()).to.deep.equal(['winSmtp.host']);
  });

  it('applies a listed path that no file sets', async () => {
    const { config, ignored, poll } = await boot(['winSmtp.port', 'winSmtp.from'], [row('winSmtp.port', '26', { Type: 'number' }), row('winSmtp.from', 'panel')]);

    expect(config.get('winSmtp.port'), 'a package default').to.equal(26);
    expect(config.get('winSmtp.from')).to.equal('panel');

    await change('winSmtp.from', 'panel again');
    await poll();

    expect(config.get('winSmtp.from')).to.equal('panel again');
    expect(ignored()).to.deep.equal([]);
  });

  it('keeps a file value that equals the stored one, so a later change of the row does not reach it', async () => {
    const { config, poll } = await boot(['winSmtp.host'], [row('winSmtp.host', 'file')]);

    await change('winSmtp.host', 'panel');
    await poll();

    expect(config.get('winSmtp.host')).to.equal('file');
  });

  it('covers the keys below a listed section that the file sets', async () => {
    const { config, poll } = await boot(['winSmtp'], [row('winSmtp.host', 'panel'), row('winSmtp.from', 'panel')]);

    await poll();

    expect(config.get('winSmtp.host')).to.equal('file');
    expect(config.get('winSmtp.from')).to.equal('panel');
  });

  it('keeps the lock when code sets the whole section to save its other keys', async () => {
    const { config, poll } = await boot(['winSmtp.host'], [row('winSmtp.host', 'panel'), row('winSmtp.password', 'panel')]);

    config.set('winSmtp', { ...config.get<object>('winSmtp'), password: 'saved', from: 'saved' });
    await change('winSmtp.password', 'saved');
    await poll();

    expect(config.get('winSmtp')).to.deep.equal({ host: 'file', password: 'saved', from: 'saved', port: 25 });
  });

  it('keeps the lock of a section when the row of another key in it applies', async () => {
    const { config, poll } = await boot(['winSmtp'], [row('winSmtp', '{"host":"panel"}', { Type: 'json' }), row('winSmtp.port', '26', { Type: 'number' })]);

    await poll();
    await poll();

    expect(config.get('winSmtp')).to.deep.equal({ host: 'file', password: 'file', port: 26 });
  });

  it('keeps the row out when onLoad() gives the path too', async () => {
    const { config, poll } = await boot(['winSmtp.host'], [row('winSmtp.host', 'panel')], { winSmtp: { host: 'code' } });

    await poll();

    expect(config.get('winSmtp.host')).to.equal('code');
  });

  it('drops the row of a section that holds a listed path the file sets', async () => {
    const { config, ignored, poll } = await boot(['winLimits.daily'], [row('winLimits', '{"daily":9,"hourly":1}', { Type: 'json' })]);

    config.set('winLimits.weekly', 7);
    await poll();

    expect(config.get('winLimits')).to.deep.equal({ daily: 5, weekly: 7 });
    expect(ignored()).to.deep.equal(['winLimits']);
  });

  it('keeps an object a protocol answers for the reference of the file', async () => {
    const { config, poll } = await boot(['winRef'], [row('winRef.smtp.password', 'panel')]);

    expect(config.get('winRef.smtp')).to.deep.equal({ user: 'prod', password: 'file' });

    for (const slug of ['winRef.smtp.user', 'winRef.smtp.region']) await asSystem(() => DbConfig.insert(row(slug, 'panel')));
    await poll();

    expect(config.get('winRef.smtp')).to.deep.equal({ user: 'prod', password: 'file' });
  });

  it('keeps a null or a scalar of the file when a row sets a key below it', async () => {
    const { config, poll } = await boot(['winEmpty'], [row('winEmpty.smtp.host', 'panel'), row('winEmpty.tls.ca', 'panel')]);

    expect(config.get('winEmpty')).to.deep.equal({ smtp: null, tls: false });

    await poll();

    expect(config.get('winEmpty')).to.deep.equal({ smtp: null, tls: false });
  });

  it('does not warn about a row nobody edited', async () => {
    const { config, ignored } = await boot(['winSmtp'], [row('winSmtp.host', 'code', { Default: 'code' }), row('winSmtp.password', 'panel', { Default: 'code' })]);

    expect(config.get('winSmtp.host')).to.equal('file');
    expect(ignored()).to.deep.equal(['winSmtp.password']);
  });

  it('refuses a list that is no list by its schema', async () => {
    const error = sinon.stub(InternalLogger, 'error');
    let refused: unknown;
    try {
      await boot('winSmtp.host', [row('winSmtp.host', 'panel')]);
    } catch (e) {
      refused = e;
    } finally {
      error.restore();
    }

    expect(refused).to.be.instanceOf(InvalidConfiguration);
    expect((refused as InvalidConfiguration).violations.map((v) => v.path)).to.deep.equal(['configuration_db_source.fileWins']);
  });

  it('asks any configuration while it loads', async () => {
    const host = testHost.config();
    host.set('configuration_db_source', { fileWins: ['winHost.a'] });
    sinon.stub(host, 'isSetByFile').callsFake((path) => path.toString() === 'winHost,a');
    for (const slug of ['winHost.a', 'winHost.b']) await asSystem(() => DbConfig.insert(row(slug, 'panel')));

    const entries = await (await DI.resolve(FileWinsEntries)).read(host, DI.get(Orm)!.Connections.get('sqlite')!);

    expect(entries.winHost).to.deep.equal({ b: 'panel' });
  });

  it('keeps out the row of a branch too', async () => {
    const { config, poll } = await boot(['winSmtp.host'], [row('winSmtp.host', 'eu', { Scope: 'region:eu' }), row('winFree.title', 'eu', { Scope: 'region:eu' })]);
    const setBranch = sinon.spy(config, 'setBranch');

    await poll();

    expect(config.isBranched('winSmtp.host')).to.equal(false);
    expect(config.isBranched('winFree.title')).to.equal(true);
    expect(setBranch.getCalls().map((c) => c.args[1])).to.deep.equal(['winFree.title']);
  });

  it('leaves the live value alone when a listed option is registered late', async () => {
    const host = testHost.config();
    host.set('configuration_db_source', { fileWins: ['winLate.host', 'winLate.port'] });
    host.set('winLate', { host: 'file', from: 'file', port: 'package' });
    sinon.stub(host, 'isSetByFile').callsFake((path) => path.toString() !== 'winLate,port');
    const bootstrapper = new DbConfigSourceBotstrapper();
    const internals = bootstrapper as unknown as { Converter: DbConfigValueConverter; syncConfigOption(v: { path: string; options: Record<string, unknown> }): Promise<void> };
    internals.Converter = await DI.resolve(DbConfigValueConverter);

    for (const path of ['winLate.host', 'winLate.from', 'winLate.port']) {
      await internals.syncConfigOption({ path, options: { expose: true, defaultValue: 'code', exposeOptions: { type: 'string', group: 'test' } } });
    }

    expect(host.get('winLate')).to.deep.equal({ host: 'file', from: 'code', port: 'code' });
  });
});
