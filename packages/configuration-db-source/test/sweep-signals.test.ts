// Ends every test with DI.dispose(), which drops the module-level @Config registrations: named to run after the other suites.
import { expect } from 'chai';
import 'mocha';
import { DI, IContainer } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Orm } from '@spinajs/orm';
import '@spinajs/log';

import { DbConfigSourceBotstrapper, DbConfigValueConverter, DbConfigWatcher } from './../src/index.js';

const EVENTS = ['di.registered.__configuration_property__', 'di.resolved.Orm', 'orm.migrated'];

/** The private members these tests drive: the sweep and its inputs. */
interface Internals {
  tableReady: boolean;
  syncExposedOptions(container: IContainer): void;
  saveConfigOptions(v: unknown): Promise<void>;
}

const internals = (b: DbConfigSourceBotstrapper) => b as unknown as Internals;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A container holding one exposed option, an Orm whose `configuration` table does not exist, and `watcher`. */
function containerWithoutTable(watcher: DbConfigWatcher): IContainer {
  const orm = {
    Connections: new Map([['default', { Options: {}, schema: () => ({ tableExists: async () => false, tableInfo: async () => null }) }]]),
  };
  const vars = [{ path: 'swept', options: { expose: true, exposeOptions: { type: 'string', group: 'g' } } }];

  return {
    get: (key: unknown) => (key === Orm ? orm : key === Configuration ? { get: () => undefined, set: () => undefined } : vars),
    resolve: () => watcher,
  } as unknown as IContainer;
}

describe('DbConfigSourceBotstrapper signals', function () {
  this.timeout(10000);

  let bootstrapper: DbConfigSourceBotstrapper;
  let swept: IContainer[];

  beforeEach(async () => {
    bootstrapper = new DbConfigSourceBotstrapper();
    swept = [];
    internals(bootstrapper).syncExposedOptions = (container: IContainer) => {
      swept.push(container);
    };
    await bootstrapper.bootstrap();
  });

  afterEach(async () => {
    await DI.dispose();
  });

  it('neither resolving the migrator nor the boot guard is a signal', () => {
    DI.emit('di.resolved.OrmMigrator', DI.RootContainer, {});
    DI.emit('di.resolved.OrmMigrationGuard', DI.RootContainer, { Enabled: true });

    expect(swept).to.have.length(0);
    expect(DI.listenerCount('di.resolved.OrmMigrator')).to.equal(0);
    expect(DI.listenerCount('di.resolved.OrmMigrationGuard')).to.equal(0);
  });

  it('looks for the table in the connection database the way postgres maps it, not as a schema of that name', async () => {
    // postgres: the connection's own Database is its default schema to tableInfo(), but a schema name to tableExists()
    const driver = {
      Options: { Database: 'app' },
      schema: () => ({
        tableExists: async (_name: string, schema?: string) => schema === undefined,
        tableInfo: async (_name: string, schema?: string) => (schema === 'app' ? [{ Name: 'Id' }] : null),
      }),
    };

    DI.emit('di.resolved.Orm', DI.RootContainer, { Connections: new Map([['default', driver]]) });
    await wait(50);

    expect(swept).to.have.length(1);
  });

  it('removes the DI listeners it added once the container is disposed', async () => {
    const second = new DbConfigSourceBotstrapper();
    const counts = () => EVENTS.map((e) => DI.listenerCount(e));
    const bootstrapped = counts();

    await DI.dispose();
    const disposed = counts();

    await second.bootstrap();
    expect(counts(), 'a bootstrap adds one listener per signal').to.eql(disposed.map((n) => n + 1));
    expect(disposed.every((n, i) => n < bootstrapped[i]), 'dispose removed the listeners of the first bootstrap').to.equal(true);
  });
});

describe('DbConfigSourceBotstrapper failed sweep', function () {
  this.timeout(10000);

  afterEach(async () => {
    await DI.dispose();
  });

  it('asks the database again after a failed sweep, and sweeps on the next signal', async () => {
    const bootstrapper = new DbConfigSourceBotstrapper();
    let saves = 0;
    internals(bootstrapper).saveConfigOptions = async () => {
      saves++;
      throw new Error('no such table: configuration');
    };

    const watcher = new DbConfigWatcher();
    const container = containerWithoutTable(watcher);
    try {
      internals(bootstrapper).syncExposedOptions(container);
      await wait(50);

      expect(internals(bootstrapper).tableReady, 'the table the failed sweep wrote to does not exist').to.equal(false);

      internals(bootstrapper).syncExposedOptions(container);
      await wait(50);

      expect(saves).to.equal(2);
    } finally {
      await watcher.dispose();
    }
  });
});

describe('DbConfigSourceBotstrapper exposed default', function () {
  it('refuses an invalid datetime default and names its option', async () => {
    const bootstrapper = new DbConfigSourceBotstrapper();
    (bootstrapper as unknown as { Converter: DbConfigValueConverter }).Converter = new DbConfigValueConverter();
    const option = { path: 'app.startsAt', options: { expose: true, defaultValue: 'nope', exposeOptions: { type: 'datetime' } } };

    let error: Error | undefined;
    await internals(bootstrapper)
      .saveConfigOptions(option)
      .catch((err: Error) => (error = err));

    expect(error?.message).to.equal('column app.startsAt: "nope" is not an ISO 8601 or SQL datetime');
  });
});
