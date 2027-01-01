import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { IOFail } from '@spinajs/exceptions';
import '@spinajs/log';
import { Migration, Orm, OrmMigration, QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import type { MySqlOrmDriver } from '@spinajs/orm-mysql';
import type { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { createTestApp } from '@spinajs/testing';
import * as sinon from 'sinon';

import { testServerDatabase } from '../src/index.js';
import type { TestDatabase } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const CONNECTION = 'tdb-server';
const DATABASES = { postgres: 'SELECT datname AS name FROM pg_database', mysql: 'SELECT schema_name AS name FROM information_schema.schemata' };

type ServerDriver = PostgresOrmDriver | MySqlOrmDriver;

@Migration(CONNECTION)
export class TestingOrmServer_2027_01_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('tdb_server_items', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name');
    });
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

/** Boots an app on `db` and migrates it, or with `migrate` false resolves its Orm as an application boot does. */
async function withApp(db: TestDatabase, fn: (driver: ServerDriver) => Promise<void>, migrate = true): Promise<void> {
  const app = await createTestApp({ config: { logger: SILENT, db: { DefaultConnection: CONNECTION, StrictTableCheck: false, Connections: [db.config] } } });
  try {
    const orm = migrate ? await db.migrate(app.container) : await app.resolve(Orm);
    await fn(orm.Connections.get(CONNECTION) as ServerDriver);
  } finally {
    await app.dispose();
  }
}

after(() => {
  DI.unregister(TestingOrmServer_2027_01_01_00_00_00);
});

for (const server of ['postgres', 'mysql'] as const) {
  const variable = (name: string) => `ORM_TEST_${server.toUpperCase()}_${name}`;
  const required = variable('REQUIRED');
  const sandbox = sinon.createSandbox();
  const withEnv = (values: NodeJS.ProcessEnv) => sandbox.stub(process, 'env').value({ ...process.env, ...values });

  describe(`testServerDatabase on ${server}`, function () {
    this.timeout(60000);

    const opened: TestDatabase[] = [];

    async function open(context: Mocha.Context, migrate?: boolean): Promise<TestDatabase> {
      const db = await testServerDatabase({ server, connection: CONNECTION, migrate });
      if (!db) {
        return context.skip();
      }

      opened.push(db);
      return db;
    }

    afterEach(async () => {
      sandbox.restore();
      for (const db of opened.splice(0)) {
        await db.dispose();
      }
    });

    it('gives every call a database of its own, which migrate() migrates', async function () {
      const a = await open(this);
      const b = await open(this);

      await withApp(a, async (driver) => {
        await driver.insert().into('tdb_server_items').values({ Name: 'in a' });
        expect(await driver.select().from('tdb_server_items')).to.have.length(1);
      });
      await withApp(b, async (driver) => {
        expect(await driver.select().from('tdb_server_items')).to.have.length(0);
      });
    });

    it('migrate: false gives an empty database whose boot does not check the migrations', async function () {
      const db = await open(this, false);

      await withApp(
        db,
        async (driver) => {
          expect(await driver.schema().tableExists('tdb_server_items')).to.equal(false);
        },
        false,
      );
    });

    it('dispose() drops the database', async function () {
      const dropped = await open(this);
      const other = await open(this);
      await withApp(dropped, () => Promise.resolve());

      await dropped.dispose();

      await withApp(other, async (driver) => {
        const databases = (await driver.executeOnDb(DATABASES[server], [], QueryContext.Select)) as { name: string }[];
        expect(databases.map((d) => d.name)).to.include(other.config.Database).and.not.include(dropped.config.Database);
      });
    });

    it('is an error, not a skip, when the server refuses the password', async function () {
      await open(this);
      withEnv({ [variable('PASSWORD')]: 'wrong', [required]: '0' });

      await expect(testServerDatabase({ server })).to.be.rejectedWith(/password authentication failed|Access denied/);
    });

    if (server === 'postgres') {
      it('turns jit off', async function () {
        await withApp(await open(this), async (driver) => {
          expect(await driver.executeOnDb('SHOW jit', [], QueryContext.Select)).to.deep.equal([{ jit: 'off' }]);
        });
      });
    }
  });

  describe(`testServerDatabase without a ${server} server`, () => {
    beforeEach(() => {
      withEnv({ [variable('PORT')]: '1', [required]: '0' });
    });

    afterEach(() => sandbox.restore());

    it('answers undefined and prints why', async () => {
      const warn = sandbox.stub(console, 'warn');

      expect(await testServerDatabase({ server })).to.equal(undefined);
      sinon.assert.calledOnceWithMatch(warn, /127\.0\.0\.1:1 does not answer/);
    });

    it('prints the code of a failure without a message', async () => {
      withEnv({ [variable('HOST')]: 'localhost' });
      const warn = sandbox.stub(console, 'warn');

      expect(await testServerDatabase({ server })).to.equal(undefined);
      sinon.assert.calledOnceWithMatch(warn, /localhost:1 does not answer: .*ECONNREFUSED/);
    });

    it(`is an error with ${required}=1`, async () => {
      process.env[required] = '1';

      await expect(testServerDatabase({ server })).to.be.rejectedWith(IOFail, new RegExp(required));
    });
  });
}
