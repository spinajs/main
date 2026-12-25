/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable prettier/prettier */
/* eslint-disable @typescript-eslint/no-floating-promises */
import { Configuration } from '@spinajs/configuration';
import { SqliteOrmDriver, SqliteColumnCompiler } from './../src/index.js';
import { NotSupported, ResourceDuplicated } from '@spinajs/exceptions';
import { Bootstrapper, DI } from '@spinajs/di';
import { Orm, ICompilerOutput, ColumnQueryCompiler, AlterColumnQueryBuilder, OrmDriver, ColumnType, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import '@spinajs/log';
import { ConnectionConf, db, migrations } from './common.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

function connection(): OrmDriver {
  return db().Connections.get('sqlite')!;
}

/**
 * Schema query builder bound to the REAL sqlite connection's container - not a
 * fake driver registering orm-sql's compilers (the mistake in orm-sql's suite).
 * `resolves the driver's own column compiler` below asserts exactly that.
 */
function schqb() {
  return connection().schema();
}

describe('Sqlite alter column', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    const bootstrappers = await DI.resolve(Array.ofType(Bootstrapper));
    for (const b of bootstrappers) {
      await b.bootstrap();
    }

    await DI.resolve(Orm);
    await (await migrations()).up();
    await db().reloadTableInfo();

    await connection().schema().createTable('alter_test', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Status').notNull();
    });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('resolves the drivers own column compiler, not orm-sqls', () => {
    // guards against the orm-sql suite's mistake: asserting MySQL output under a
    // sqlite label because the container held orm-sql's compilers all along
    const builder = new AlterColumnQueryBuilder(connection().Container as any, 'Status', ColumnType.ENUM, ['a', 'b', 'c']);
    const compiler = connection().Container.resolve<ColumnQueryCompiler>(ColumnQueryCompiler, [builder]);

    expect(compiler).to.be.instanceOf(SqliteColumnCompiler);
  });

  it('add column renders the sqlite column body, not mysql', () => {
    // behavioural proof of the same thing: mysql renders enum as ENUM('a','b','c'),
    // sqlite as unconstrained TEXT
    const result = schqb()
      .alterTable('alter_test', (table) => {
        table.enum('NewStatus', ['a', 'b', 'c']);
      })
      .toDB() as ICompilerOutput[];

    expect(result).to.have.lengthOf(1);
    expect(result[0].expression).to.match(/TEXT/);
    expect(result[0].expression).to.not.match(/ENUM/i);
  });

  it('modify compiled on its own throws NotSupported: only the connection can rebuild the table', () => {
    expect(() =>
      schqb()
        .alterTable('alter_test', (table) => {
          table.string('Status', 64).modify();
        })
        .toDB(),
    ).to.throw(NotSupported, /Status/);
  });

  it('modify rebuilds the table with the new definition, keeping rows, keys and indexes', async () => {
    await connection().insert().into('alter_test').values({ Status: 'a' });
    await connection().index().table('alter_test').name('alter_test_status').columns(['Status']);

    await connection().schema().alterTable('alter_test', (table) => {
      const c = table.string('Status', 64);
      c.default().value('z');
      c.modify();
    });

    // nullable and defaulted now
    await connection().insert().into('alter_test').values({ Status: null });
    await connection().schema().raw('INSERT INTO alter_test DEFAULT VALUES');
    const rows = (await connection().select().from('alter_test').orderBy('Id')) as any[];
    expect(rows.map((r) => [r.Id, r.Status])).to.deep.equal([
      [1, 'a'],
      [2, null],
      [3, 'z'],
    ]);

    const master = (await (connection() as SqliteOrmDriver).executeOnDb(`SELECT type, name FROM sqlite_master WHERE tbl_name LIKE 'alter_test%'`, [], QueryContext.Select)) as any[];
    expect(master.filter((m) => m.type === 'index').map((m) => m.name)).to.include('alter_test_status');
    expect(master.map((m) => m.name)).to.not.include('alter_test__rebuild');
  });

  it('modify keeps a primary key the builder does not restate', async () => {
    await connection().schema().createTable('alter_pk', (table) => {
      table.string('Key', 36).primaryKey().notNull();
      table.int('UserId').notNull();
    });
    await connection().insert().into('alter_pk').values({ Key: 'k', UserId: 1 });

    await connection().schema().alterTable('alter_pk', (table) => {
      table.string('Key', 64).notNull().modify();
      table.int('UserId').modify();
    });

    await connection().insert().into('alter_pk').values({ Key: 'other', UserId: null });
    await expect(connection().insert().into('alter_pk').values({ Key: 'k', UserId: 2 })).to.be.rejectedWith(ResourceDuplicated);
  });

  it('adds a column and renames the table in one alterTable()', async () => {
    await connection()
      .schema()
      .alterTable('alter_test', (table) => {
        table.rename('alter_renamed');
        table.int('Counter');
      });

    await connection().insert().into('alter_renamed').values({ Status: 'a', Counter: 2 });
    expect(await connection().select().from('alter_renamed')).to.deep.equal([{ Id: 1, Status: 'a', Counter: 2 }]);
  });

  it('modify refuses a builder that also adds, drops or renames', async () => {
    await expect(
      connection().schema().alterTable('alter_test', (table) => {
        table.string('Status', 64).modify();
        table.int('Counter');
      }),
    ).to.be.rejectedWith(NotSupported);
  });

  it('add column should not emit MySQL AFTER clause on sqlite', () => {
    const result = schqb()
      .alterTable('alter_test', (table) => {
        table.int('NewCol').after('Id');
      })
      .toDB() as ICompilerOutput[];

    expect(result.every((r) => !/AFTER/i.test(r.expression as string))).to.be.true;
  });

  it('widening an enum column rebuilds the table (queue migration)', async () => {
    // the same alteration as @spinajs/queue's Queue_2026_07_17_00_00_00
    await connection().schema().alterTable('alter_test', (table) => {
      const c = table.enum('Status', ['error', 'success', 'created', 'executing', 'retrying', 'dead']).notNull();
      c.default().value('created');
      c.modify();
    });

    await connection().schema().raw('INSERT INTO alter_test DEFAULT VALUES');
    const rows = (await connection().select().from('alter_test')) as any[];
    expect(rows.map((r) => r.Status)).to.deep.equal(['created']);
  });

  it('add int column should work against real sqlite (production migration case)', async () => {
    // @spinajs/queue's Queue_2026_06_30_00_00_00 migration adds an int column -
    // this is the one alter operation with a real production caller
    await expect(
      connection().schema().alterTable('alter_test', (table) => {
        table.int('Counter');
      }),
    ).to.be.fulfilled;

    await connection().insert().into('alter_test').values({ Status: 'a', Counter: 5 });
    const rows = (await connection().select().from('alter_test')) as any[];
    expect(rows[0].Counter).to.eq(5);
  });

  it('add boolean column should work against a table that already has rows', async () => {
    // THE TRAP: CREATE TABLE bakes an unconditional NOT NULL into a boolean body.
    // sqlite refuses to ADD a NOT NULL column without a non-null default, so this
    // fails once the table holds data - an empty table hides the bug entirely.
    await connection().insert().into('alter_test').values({ Status: 'a' });

    await expect(
      connection().schema().alterTable('alter_test', (table) => {
        table.boolean('IsActive');
      }),
    ).to.be.fulfilled;
  });

  it('add boolean column keeps enforcing the 0/1 domain', async () => {
    // dropping NOT NULL from the add path must not cost us the CHECK constraint
    await connection().schema().alterTable('alter_test', (table) => {
      table.boolean('IsActive');
    });

    await expect(connection().insert().into('alter_test').values({ Status: 'a', IsActive: 7 })).to.be.rejected;
    await expect(connection().insert().into('alter_test').values({ Status: 'a', IsActive: 1 })).to.be.fulfilled;
  });

  it('add primary key column still surfaces sqlites own error', async () => {
    // sqlite cannot add a PRIMARY KEY / UNIQUE column at all - it rejects the mysql
    // spelling (`INT PRIMARY KEY AUTO_INCREMENT`) just as it rejects the sqlite one,
    // so this is not a dialect bug and predates the alter-path fix. We deliberately
    // do NOT strip the clause: that would silently create a column lacking the
    // constraint the caller asked for. Let the driver's error speak instead.
    await expect(
      connection().schema().alterTable('alter_test', (table) => {
        table.int('OtherId').primaryKey().autoIncrement();
      }),
    ).to.be.rejected;
  });

  it('add boolean column honours an explicit notNull + default', async () => {
    await connection().insert().into('alter_test').values({ Status: 'a' });

    await expect(
      connection().schema().alterTable('alter_test', (table) => {
        const c = table.boolean('IsActive').notNull();
        c.default().value(0);
      }),
    ).to.be.fulfilled;
  });
});
