import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { Connection, ConnectionState, Model, ModelBase, Orm, Primary, QueryContext, SessionSettingsQueryBuilder, UniqueViolation } from '@spinajs/orm';
import { PostgresTransactions } from '@spinajs/orm-postgres';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver, type PglitePool } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const CONNECTION = 'pglite-test';
const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

@Connection(CONNECTION)
@Model('pgl_items')
class PglItem extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

function pgliteConfiguration(connection: Record<string, unknown>): Class<Configuration> {
  return class PgliteTestConfiguration extends FrameworkConfiguration {
    public async resolve(): Promise<void> {
      await super.resolve();
      this.set('logger', SILENT);
      this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION, ...connection }] });
    }
  };
}

interface Booted {
  app: TestApp;
  orm: Orm;
  driver: PgliteOrmDriver;
}

async function boot(connection: Record<string, unknown>): Promise<Booted> {
  const app = await createTestApp({ configuration: pgliteConfiguration(connection), register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
  const orm = await app.resolve(Orm);
  return { app, orm, driver: orm.Connections.get(CONNECTION) as PgliteOrmDriver };
}

async function withDriver(connection: Record<string, unknown>, fn: (booted: Booted) => Promise<void>): Promise<void> {
  const booted = await boot(connection);
  try {
    await fn(booted);
  } finally {
    await booted.app.dispose();
  }
}

const select = (driver: PgliteOrmDriver, sql: string, params: unknown[] = []) => driver.executeOnDb(sql, params, QueryContext.Select) as Promise<unknown[]>;

describe('PgliteOrmDriver', function () {
  it('boots as orm-driver-pglite and round-trips a model', async () => {
    await withDriver({}, async ({ orm, driver }) => {
      await driver.schema().createTable('pgl_items', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name');
      });
      await orm.reloadTableInfo();

      await new PglItem({ Name: 'first' }).insert();

      expect((await PglItem.all()).map((i) => i.Name)).to.deep.equal(['first']);
      expect(driver.Lifecycle.State).to.equal(ConnectionState.Connected);
    });
  });

  it('runs the session in UTC and in the configured schema, creating it', async () => {
    await withDriver({ Options: { Schema: 'suite_a' } }, async ({ driver }) => {
      expect(await select(driver, 'SHOW TimeZone')).to.deep.equal([{ TimeZone: 'UTC' }]);
      expect(await select(driver, 'SELECT current_schema() AS s')).to.deep.equal([{ s: 'suite_a' }]);
    });
  });

  it('rolls back a failed savepoint and keeps the outer transaction', async () => {
    await withDriver({}, async ({ driver }) => {
      await driver.schema().createTable('pgl_tx', (t) => {
        t.int('Id').primaryKey();
      });

      await driver.transaction(async () => {
        await driver.executeOnDb('INSERT INTO pgl_tx ("Id") VALUES (?)', [1], QueryContext.Insert);
        await driver
          .transaction(async () => {
            await driver.executeOnDb('INSERT INTO pgl_tx ("Id") VALUES (?)', [2], QueryContext.Insert);
            throw new Error('roll back the savepoint');
          })
          .catch(() => undefined);
      });

      expect(await select(driver, 'SELECT "Id" FROM pgl_tx ORDER BY "Id"')).to.deep.equal([{ Id: 1 }]);
    });
  });

  /** Lets `stage` change each statement a leased client sends: run something before it, or fail it unsent. */
  function staged(driver: PgliteOrmDriver, stage: (text: string, query: (text: string) => Promise<unknown>) => Promise<void>): void {
    const pool = (driver as unknown as { Pool: PglitePool }).Pool;
    const lease = pool.connect.bind(pool);
    pool.connect = async (searchPath?: string) => {
      const client = await lease(searchPath);
      const query = client.query.bind(client);
      client.query = async (text: string, params?: unknown[]) => {
        await stage(text, query);
        return query(text, params);
      };
      return client;
    };
  }

  it('leaves the session usable after a transaction fails to open', async () => {
    await withDriver({}, async ({ driver }) => {
      // one query before SET TRANSACTION makes PostgreSQL refuse it (25001), as a hot standby refuses SERIALIZABLE
      staged(driver, async (text, query) => {
        if (text.startsWith('SET TRANSACTION')) {
          await query('SELECT 1');
        }
      });

      await expect(driver.transaction(async () => 1, { isolation: 'SERIALIZABLE' })).to.be.rejectedWith(/before any query/);
      expect(await select(driver, 'SELECT 1 AS ok')).to.deep.equal([{ ok: 1 }]);
      expect(await driver.transaction(() => select(driver, 'SELECT 2 AS ok'))).to.deep.equal([{ ok: 2 }]);
    });
  });

  it('leaves the session outside the failed transaction when its ROLLBACK fails', async () => {
    await withDriver({}, async ({ driver }) => {
      await driver.schema().createTable('pgl_abandoned', (t) => {
        t.int('Id').primaryKey();
      });
      let refuse = true;
      staged(driver, (text) => {
        if (text === 'ROLLBACK' && refuse) {
          refuse = false;
          return Promise.reject(new Error('the ROLLBACK failed'));
        }
        return Promise.resolve();
      });

      const failed = driver.transaction(async () => {
        await driver.executeOnDb('INSERT INTO pgl_abandoned ("Id") VALUES (?)', [1], QueryContext.Insert);
        throw new Error('the work failed');
      });
      await expect(failed).to.be.rejectedWith('the work failed');
      expect(refuse, 'the driver sent its ROLLBACK').to.equal(false);

      expect(await select(driver, 'SELECT "Id" FROM pgl_abandoned')).to.deep.equal([]);
      await driver.transaction(() => driver.executeOnDb('INSERT INTO pgl_abandoned ("Id") VALUES (?)', [2], QueryContext.Insert));
      expect(await select(driver, 'SELECT "Id" FROM pgl_abandoned')).to.deep.equal([{ Id: 2 }]);
    });
  });

  it('queues a second outermost transaction behind the first', async () => {
    await withDriver({}, async ({ driver }) => {
      const order: string[] = [];
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });

      const first = driver.transaction(async () => {
        order.push('first:start');
        await gate;
        order.push('first:end');
      });
      const second = driver.transaction(() => {
        order.push('second');
        return Promise.resolve();
      });

      await new Promise((resolve) => setTimeout(resolve, 50));
      open();
      await Promise.all([first, second]);

      expect(order).to.deep.equal(['first:start', 'first:end', 'second']);
      expect(driver.supportedFeatures().concurrentTransactions).to.equal(false);
    });
  });

  it('keeps the database when a transaction holds the session longer than a health check waits', async () => {
    await withDriver({ Pool: { AcquireTimeout: 50 }, Resilience: { HealthCheckInterval: 20 } }, async ({ driver }) => {
      await driver.schema().createTable('pgl_busy', (t) => {
        t.int('Id').primaryKey();
      });

      await driver.transaction(async () => {
        await driver.executeOnDb('INSERT INTO pgl_busy ("Id") VALUES (?)', [1], QueryContext.Insert);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await driver.executeOnDb('INSERT INTO pgl_busy ("Id") VALUES (?)', [2], QueryContext.Insert);
      });

      expect(await select(driver, 'SELECT "Id" FROM pgl_busy ORDER BY "Id"')).to.deep.equal([{ Id: 1 }, { Id: 2 }]);
      expect(driver.Lifecycle.State).to.equal(ConnectionState.Connected);
    });
  });

  it('starts from a dumped data directory given as a file path', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'orm-pglite-')), 'template.tar');

    await withDriver({}, async ({ driver }) => {
      await driver.schema().createTable('pgl_seed', (t) => {
        t.int('Id').primaryKey();
      });
      await driver.executeOnDb('INSERT INTO pgl_seed ("Id") VALUES (?)', [7], QueryContext.Insert);
      writeFileSync(path, new Uint8Array(await (await driver.dumpDataDir()).arrayBuffer()));
    });

    await withDriver({ Options: { LoadDataDir: path } }, async ({ driver }) => {
      expect(await select(driver, 'SELECT "Id" FROM pgl_seed')).to.deep.equal([{ Id: 7 }]);
    });
  });

  it('maps a duplicate key to UniqueViolation', async () => {
    await withDriver({}, async ({ driver }) => {
      await driver.schema().createTable('pgl_unique', (t) => {
        t.int('Id').primaryKey();
      });
      await driver.executeOnDb('INSERT INTO pgl_unique ("Id") VALUES (?)', [1], QueryContext.Insert);

      await expect(driver.executeOnDb('INSERT INTO pgl_unique ("Id") VALUES (?)', [1], QueryContext.Insert)).to.be.rejectedWith(UniqueViolation);
    });
  });

  it('inherits upsertGuard from the PostgreSQL driver', async () => {
    await withDriver({}, async ({ driver }) => {
      expect(driver.supportedFeatures().upsertGuard).to.equal(true);
    });
  });

  it('reports one session in its pool metrics', async () => {
    await withDriver({}, async ({ driver }) => {
      expect(driver.poolMetrics()).to.deep.equal({ Size: 1, InUse: 0, Waiting: 0 });
    });
  });

  it('inherits the PostgreSQL Transactions subclass', async () => {
    await withDriver({}, async ({ driver }) => {
      expect(driver.Transactions).to.be.instanceOf(PostgresTransactions);
    });
  });

  it('inherits sessionSettings from the PostgreSQL driver', async () => {
    await withDriver({}, async ({ driver }) => {
      expect(driver.supportedFeatures().sessionSettings).to.equal(true);
      expect(() => driver.Container.resolve(SessionSettingsQueryBuilder, [driver, { 'app.a': 'b' }]).toDB()).to.not.throw();
    });
  });

  it('answers ping() with false once a failed ROLLBACK broke the session', async () => {
    await withDriver({}, async ({ driver }) => {
      const pool = (driver as unknown as { Pool: PglitePool }).Pool;
      const db = (pool as unknown as { db: PGlite }).db;
      const client = await pool.connect();
      expect(await driver.ping()).to.equal(true);

      db.exec = () => Promise.reject(new Error('the session is broken'));
      const waiting = pool.connect();
      client.release(true);
      await expect(waiting).to.be.rejectedWith(/failed to roll back/);

      expect(await driver.ping()).to.equal(false);
    });
  });

  it('closes PGlite on disconnect and never reconnects to a fresh database', async () => {
    await withDriver({}, async ({ driver }) => {
      await driver.disconnect();

      expect(driver.Lifecycle.State).to.equal(ConnectionState.Disconnected);
      await expect(select(driver, 'SELECT 1')).to.be.rejected;
      expect(await driver.ping()).to.equal(false);
    });
  });
});
