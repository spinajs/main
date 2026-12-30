import { expect } from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, ConfigVarProtocol, FrameworkConfiguration, IConfigLike } from '@spinajs/configuration';
import { InternalLogger } from '@spinajs/internal-logger';
import { testHost } from '@spinajs/authz-testing';

import { CONFIGURATION_DB_CHANGED_EVENT, ConfiguratioDbSource, DbConfig, DbConfigSourceBotstrapper, DbConfigValueConverter, DbConfigWatcher } from '../src/index.js';
import { bootDb, DbHandle } from './support/db.js';

const TOKEN = 'watchedReference.token';
const BOX = 'watchedReference.box';
const PASSWORD = 'watchedReference.password';

const SCHEMA = {
  $id: 'test-watched-reference',
  $configurationModule: 'watchedReference',
  type: 'object',
  properties: { token: { type: 'string' }, box: { type: 'object' }, password: { type: 'string', not: { pattern: '^[a-zA-Z0-9-]+://' } } },
};

class FileLikeSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({
      db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }] },
      watchedReference: { token: 'from file' },
    } as IConfigLike);
  }
}

class WatchVaultProtocol extends ConfigVarProtocol {
  public get Protocol() {
    return 'watch-vault://';
  }

  public getVar(path: string): Promise<string> {
    return Promise.resolve(`secret of ${path}`);
  }
}

class WatchedConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [new FileLikeSource(), this.Container.resolve(ConfiguratioDbSource)];
  }
}

type ExposedOption = { path: string; options: Record<string, unknown> };
type Internals = { Converter: DbConfigValueConverter; configuration: Configuration; syncConfigOption(v: ExposedOption): Promise<void> };

describe('watch poll with a row that holds a reference', function () {
  this.timeout(10000);

  let db: DbHandle;
  let child: IContainer;
  let config: FrameworkConfiguration;
  let bootstrapper: DbConfigSourceBotstrapper;
  let info: sinon.SinonStub;
  let error: sinon.SinonStub;
  const changed = sinon.spy();

  before(async () => {
    await testHost.installHost();
    db = await bootDb((path, value) => testHost.config().set([...path], value));
    DI.on(CONFIGURATION_DB_CHANGED_EVENT, changed);
  });

  afterEach(async () => {
    sinon.restore();
    changed.resetHistory();
    await child.dispose();
    await DbConfig.destroy().where('Group', 'test');
  });

  after(async () => {
    DI.off(CONFIGURATION_DB_CHANGED_EVENT, changed);
    await db.dispose();
    testHost.config().reset();
    await testHost.uninstallHost();
  });

  const insert = (Slug: string, Value: string, Scope = 'shared', Type: 'string' | 'json' = 'string') => DbConfig.insert({ Slug, Value, Scope, Group: 'test', Type, Watch: true, Exposed: true });
  const boxWith = (list: unknown[]) => JSON.stringify({ host: 'mail.test', list });

  async function boot(): Promise<void> {
    child = DI.child();
    child.register(SCHEMA).asValue('__configurationSchema__');
    child.register(WatchVaultProtocol).as(ConfigVarProtocol);
    child.register(WatchedConfiguration).as(Configuration);
    config = (await child.resolve(Configuration)) as FrameworkConfiguration;

    bootstrapper = new DbConfigSourceBotstrapper();
    const internals = bootstrapper as unknown as Internals;
    internals.Converter = await DI.resolve(DbConfigValueConverter);
    internals.configuration = config;

    info = sinon.stub(InternalLogger, 'info');
    error = sinon.stub(InternalLogger, 'error');
  }

  const logged = () => info.getCalls().filter((c) => c.args[2] === 'configuration-db-source').map((c) => c.args[0] as unknown);

  for (const slug of [TOKEN, PASSWORD]) {
    it(`keeps the loaded value of ${slug} and logs the row once`, async () => {
      await insert(slug, 'watch-vault://mail');
      await boot();

      await bootstrapper.refreshWatched();
      await bootstrapper.refreshWatched();

      expect(config.get(slug)).to.equal('secret of mail');
      expect(changed.called).to.equal(false);
      expect(error.called).to.equal(false);
      expect(logged()).to.deep.equal([{ slug, scope: 'shared' }]);
    });
  }

  it('leaves a json row with a reference inside alone, also when another field of it changes', async () => {
    await insert(BOX, boxWith(['a', { pass: 'watch-vault://mail' }]), 'shared', 'json');
    await boot();
    const loaded = { host: 'mail.test', list: ['a', { pass: 'secret of mail' }] };

    await bootstrapper.refreshWatched();
    expect(config.get(BOX)).to.deep.equal(loaded);

    await DbConfig.update({ Value: boxWith(['b', { pass: 'watch-vault://mail' }]) }).where('Slug', BOX);
    await bootstrapper.refreshWatched();
    await bootstrapper.refreshWatched();

    expect(config.get(BOX)).to.deep.equal(loaded);
    expect(changed.called).to.equal(false);
    expect(logged()).to.have.length(2);
  });

  it('leaves a branch row that holds a reference alone', async () => {
    await insert(TOKEN, 'watch-vault://eu', 'region:eu');
    await boot();
    const setBranch = sinon.spy(config, 'setBranch');

    await bootstrapper.refreshWatched();

    expect(setBranch.called).to.equal(false);
    expect(logged()).to.deep.equal([{ slug: TOKEN, scope: 'region:eu' }]);
  });

  it('keeps the old value when a row changes to a reference, until the next load', async () => {
    await insert(TOKEN, 'plain');
    await boot();
    await bootstrapper.refreshWatched();
    expect(logged()).to.have.length(0);

    await DbConfig.update({ Value: 'watch-vault://mail' }).where('Slug', TOKEN);
    await bootstrapper.refreshWatched();
    await bootstrapper.refreshWatched();

    expect(config.get(TOKEN)).to.equal('plain');
    expect(changed.called).to.equal(false);
    expect(logged()).to.have.length(1);

    await config.load();
    expect(config.get(TOKEN)).to.equal('secret of mail');
  });

  it('applies a row that changes from a reference to a plain value', async () => {
    await insert(TOKEN, 'watch-vault://mail');
    await boot();
    await bootstrapper.refreshWatched();

    await DbConfig.update({ Value: 'plain' }).where('Slug', TOKEN);
    await bootstrapper.refreshWatched();

    expect(config.get(TOKEN)).to.equal('plain');
    expect(changed.calledOnce).to.equal(true);
  });

  it('applies nothing when the watcher is disposed while a row is looked at', async () => {
    await insert(TOKEN, 'plain');
    await boot();
    await DbConfig.update({ Value: 'new' }).where('Slug', TOKEN);
    sinon.stub(config, 'isReference').callsFake(async () => {
      await DI.get(DbConfigWatcher)!.dispose();
      return false;
    });

    await bootstrapper.refreshWatched();

    expect(config.get(TOKEN)).to.equal('plain');
  });

  for (const { slug, type, stored, loaded } of [
    { slug: TOKEN, type: 'string', stored: 'watch-vault://mail', loaded: 'secret of mail' },
    { slug: BOX, type: 'json', stored: boxWith(['watch-vault://mail']), loaded: { host: 'mail.test', list: ['secret of mail'] } },
  ] as const) it(`keeps the loaded value of a ${type} row when code declares the option after the start`, async () => {
    await insert(slug, stored, 'shared', type);
    await boot();
    const get = sinon.stub(DI.RootContainer, 'get');
    get.callThrough();
    get.withArgs(Configuration).returns(config);

    await (bootstrapper as unknown as Internals).syncConfigOption({ path: slug, options: { expose: true, defaultValue: 'code', exposeOptions: { type, group: 'test', watch: true } } });

    expect(config.get(slug)).to.deep.equal(loaded);
    expect(error.called).to.equal(false);
  });
});
