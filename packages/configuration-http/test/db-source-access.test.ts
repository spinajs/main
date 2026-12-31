import { DI } from '@spinajs/di';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { Orm, OrmMigrationGuard, OrmMigrator } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { AuthorizationModel, AuthzService, SYSTEM, currentPrincipal, runWithPrincipal } from '@spinajs/authz';
import { ListStaticModel, testHost, userPrincipal } from '@spinajs/authz-testing';
import { DbConfig, DbConfigSourceBotstrapper, DbConfigWatcher } from '@spinajs/configuration-db-source';
import { expect } from 'chai';
import 'mocha';

import { testConfig } from './common.js';
import { ConfigurationHttpBootstrapper } from '../src/bootstrap.js';

const EXPOSED = 'dbSourceAccess.limit';
const WATCHED = 'dbSourceAccess.title';

describe('the guarded configuration table and the queries of configuration-db-source', function () {
  this.timeout(25000);

  const caller = userPrincipal('reader');
  let openGate: () => void;
  const gate = new Promise<void>((resolve) => (openGate = resolve));
  // Permits nobody anything; its init waits for openGate(), so a test can look at a service half way through its boot.
  const gated = Object.assign(new ListStaticModel({ name: 'gated', votes: () => ({}), lists: { 'configuration:read': { kind: 'terms', permit: [], deny: [] } } }), { init: () => gate });
  const model = testHost.named('gated', testHost.instance(gated));
  let source: DbConfigSourceBotstrapper;

  const asSystem = <T>(fn: () => PromiseLike<T>) => runWithPrincipal(SYSTEM, async () => fn());

  /** What a list of the table answers to the current principal: the error, or undefined when it was served. */
  const refusal = async (list: () => PromiseLike<unknown>): Promise<Error | undefined> => {
    try {
      await list();
      return undefined;
    } catch (err) {
      return err as Error;
    }
  };

  async function expectRefused(accessList: 'AuthzConfigError' | 'AccessDenied'): Promise<void> {
    const asNobody = (fn: () => Promise<void>) => fn();
    const asUser = (fn: () => Promise<void>) => runWithPrincipal(caller, fn);
    for (const run of [asNobody, asUser]) {
      await run(async () => {
        expect((await refusal(() => DbConfig.select()))?.message, 'a plain list').to.contain("a select of DbConfig (@AccessResource 'configuration') runs without");
        expect((await refusal(() => DbConfig.select().accessible('configuration:read')))?.constructor.name, 'an access list').to.equal(accessList);
      });
    }
  }

  /** Sweep (insert, read, update) and poll (list), all started by a user who may read nothing. */
  async function expectSourceWorks(title: string): Promise<void> {
    // not destroy(): a delete of an access resource waits for the authorization service
    await asSystem(() => DbConfig.update({ Slug: `${EXPOSED}.${title}` }).where('Slug', EXPOSED));
    await asSystem(() => DbConfig.update({ Value: title }).where('Slug', WATCHED));

    await runWithPrincipal(caller, async () => {
      await source.bootstrap();
      await source.whenSwept();
      await asSystem(() => DbConfig.update({ Label: 'stale' }).where('Slug', EXPOSED));
      await source.bootstrap();
      await source.whenSwept();
      await source.refreshWatched();
      expect(currentPrincipal()).to.equal(caller);
    });

    const row = await asSystem(() => DbConfig.where('Slug', EXPOSED).first());
    expect(row?.Value).to.equal(20);
    expect(row?.Label).to.equal('Limit');
    expect(testHost.config().get(WATCHED)).to.equal(title);
  }

  before(async () => {
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    DI.register(model).as(AuthorizationModel);
    DI.register({ path: EXPOSED, options: { expose: true, defaultValue: 20, exposeOptions: { type: 'number', group: 'test', label: 'Limit' } } }).asValue('__configuration_property__');

    const cfg = await testHost.installHost();
    const { db, logger, authz } = testConfig();
    // the environment in which the ORM guard throws
    cfg.set([], { db, logger, authz, process: { env: { APP_ENV: 'test' } } });

    new ConfigurationHttpBootstrapper().bootstrap();
    source = await DI.resolve(DbConfigSourceBotstrapper);
    await migrateTestDatabase();
    await asSystem(() => DbConfig.insert({ Slug: WATCHED, Value: 'old', Group: 'test', Type: 'string', Watch: true, Exposed: true }));
  });

  after(async () => {
    openGate();
    source.unbind();
    await DI.get(DbConfigWatcher)?.dispose();
    DI.uncache(DbConfigWatcher);
    DI.uncache(DbConfigSourceBotstrapper);
    await DI.get(Orm)?.dispose();
    DI.uncache(Orm);
    DI.uncache(OrmMigrator);
    DI.uncache(OrmMigrationGuard);
    await testHost.uninstallHost();
    DI.unregister(AuthorizationModel, model);
    DI.unregister(SqliteOrmDriver);
  });

  it('before the authorization service is booted', async () => {
    await expectRefused('AuthzConfigError');
    await expectSourceWorks('not booted');
    expect(DI.has(AuthzService)).to.equal(false);
  });

  it('after the boot of the service was refused', async () => {
    testHost.config().set(['authz', 'models'], ['no-such-model']);
    expect(await refusal(async () => DI.resolve(AuthzService))).to.be.instanceOf(Error);

    await expectRefused('AuthzConfigError');
    await expectSourceWorks('boot refused');
  });

  it('while the service boots', async () => {
    testHost.config().set(['authz', 'models'], ['gated']);
    const booting = Promise.resolve(DI.resolve(AuthzService));

    await expectRefused('AuthzConfigError');
    await expectSourceWorks('booting');

    openGate();
    await booting;
  });

  it('with a booted service whose model permits nothing', async () => {
    await expectRefused('AccessDenied');
    await expectSourceWorks('booted');
  });

  it('after the service is disposed', async () => {
    await DI.get(AuthzService)?.dispose();

    await expectRefused('AuthzConfigError');
    await expectSourceWorks('disposed');
  });
});
