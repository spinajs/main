/**
 * Recursive queries (`withRecursive()`, a `@Recursive()` populate) against a live SQL Server
 * ( docker compose --profile test up -d mssql ). Without a server the suite prints one line and is skipped;
 * ORM_TEST_REQUIRE_MSSQL=1 makes a missing server fail it.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Connection, HasMany, Model, ModelBase, Orm, OrmException, Primary, Recursive, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import mssql from 'mssql';
import 'mocha';
import { randomBytes } from 'node:crypto';
import { MsSqlOrmDriver } from '../src/index.js';

const DATABASE = `v4_ox_77d_${randomBytes(4).toString('hex')}`;
const CONNECTION = 'mssql-recursive-server';
const SERVER = { Host: 'localhost', User: 'sa', Password: 'yourStrong(!)Password' };
// Ids 1..CHAIN, each the child of the one before: an anchor on Id n walks CHAIN - n + 1 rows.
const CHAIN = 1100;

const dropDatabase = (name: string) => `IF DB_ID(N'${name}') IS NOT NULL BEGIN ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}] END`;

class RecursiveServerConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-mssql', Name: CONNECTION, Database: DATABASE, ...SERVER, Options: { TrustServerCertificate: true } }] },
      },
      (target: unknown, source: unknown) => (Array.isArray(target) ? target.concat(source) : undefined),
    );
  }
}

@Connection(CONNECTION)
@Model('rc_category')
class RcCategory extends ModelBase<RcCategory> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('RcCategory', { foreignKey: 'parent_id' })
  public Children: Relation<RcCategory, RcCategory>;
}

const names = (category: RcCategory): string[] => [category.Name, ...[...category.Children].flatMap(names)];

const run = async (database: string, statement: string) => {
  const pool = await new mssql.ConnectionPool({ server: SERVER.Host, user: SERVER.User, password: SERVER.Password, database, options: { trustServerCertificate: true } }).connect();
  try {
    await pool.request().query(statement);
  } finally {
    await pool.close();
  }
};

describe('mssql recursive CTE (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  let driver: MsSqlOrmDriver;
  let created = false;

  const chainFrom = (start: number) => driver.select().from('rc_chain').columns(['Id', 'parent_id']).withRecursive('parent_id', 'Id').where('Id', start).asRaw<Array<{ Id: number }>>();

  before(async function () {
    try {
      await run('master', `CREATE DATABASE [${DATABASE}]`);
      created = true;
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') {
        throw err;
      }

      console.warn(`      MSSQL at localhost is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead): ${(err as Error).message}`);
      this.skip();
    }

    await run(
      DATABASE,
      'CREATE TABLE rc_category (Id INT PRIMARY KEY, parent_id INT NULL, Name NVARCHAR(40) NOT NULL); ' +
        "INSERT INTO rc_category VALUES (1, NULL, N'root'), (2, 1, N'a'), (3, 1, N'b'), (4, 2, N'a1'), (5, NULL, N'other root'); " +
        'CREATE TABLE rc_chain (Id INT PRIMARY KEY, parent_id INT NULL); ' +
        `INSERT INTO rc_chain SELECT TOP (${CHAIN}) n, NULLIF(n - 1, 0) FROM (SELECT ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b) numbers`,
    );

    DI.clearCache();
    DI.register(RecursiveServerConf).as(Configuration);
    DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
    orm = await DI.resolve(Orm);
    driver = orm.Connections.get(CONNECTION) as MsSqlOrmDriver;
  });

  after(async () => {
    try {
      await orm?.dispose();
    } finally {
      if (created) {
        await run('master', dropDatabase(DATABASE));
      }
      DI.unregister(RecursiveServerConf);
      DI.clearCache();
    }
  });

  it('walks a tree with withRecursive() and columns', async () => {
    const rows = await driver.select().from('rc_category').columns(['Id', 'parent_id', 'Name']).withRecursive('parent_id', 'Id').where('Id', 1).asRaw<Array<{ Id: number }>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([1, 2, 3, 4]);
  });

  it('walks a tree with withRecursive() and no selected column', async () => {
    const rows = await driver.select().from('rc_category').withRecursive('parent_id', 'Id').where('Id', 2).asRaw<Array<Record<string, unknown>>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([2, 4]);
    expect(rows.map((r) => Object.keys(r).sort())).to.deep.eq(rows.map(() => ['Id', 'Name', 'parent_id']));
  });

  it('binds two anchor conditions in order', async () => {
    const rows = await driver.select().from('rc_category').columns(['Id', 'parent_id']).withRecursive('parent_id', 'Id').where('Id', '>=', 2).where('Id', '<=', 3).asRaw<Array<{ Id: number }>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([2, 3, 4]);
  });

  it('populates a @Recursive() relation', async () => {
    const roots = await RcCategory.query().where('Id', 1).populate('Children');

    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
  });

  it('walks 150 levels, past the server default of 100', async () => {
    const rows = await chainFrom(CHAIN - 149);

    expect(rows).to.have.length(150);
  });

  it('walks 1001 rows, the 1000 recursion levels the statement allows', async () => {
    const rows = await chainFrom(CHAIN - 1000);

    expect(rows).to.have.length(1001);
  });

  it('fails with the server error one level deeper', async () => {
    const error = await chainFrom(CHAIN - 1001).then(
      () => undefined,
      (err: Error) => err,
    );

    expect(error, 'a 1002-row chain must fail').to.be.instanceOf(OrmException);
    expect(String(error) + String((error as Error & { cause?: unknown }).cause)).to.match(/maximum recursion 1000 has been exhausted before statement completion/);
  });

  const failure = (statement: string) =>
    run(DATABASE, statement).then(
      () => 'accepted',
      // mssql keeps the earlier errors of a failed batch in precedingErrors; message holds only the last one.
      (err: Error & { precedingErrors?: Error[] }) => [...(err.precedingErrors ?? []), err].map((e) => e.message).join('\n'),
    );

  it('refuses a recursive whereIn() sub-select before the server sees it, and walking first then filtering works', async () => {
    const walk = () => driver.select().from('rc_category').columns(['Id']).withRecursive('parent_id', 'Id').where('Id', 2);
    const embedded = await driver.select().from('rc_category').whereIn('Id', walk()).then(
      () => undefined,
      (err: Error) => err,
    );

    expect(String(embedded)).to.match(/cannot be a sub-select \(whereIn \/ whereExist\) on SQL Server/);

    const ids = (await walk().asRaw<Array<{ Id: number }>>()).map((r) => r.Id);
    const rows = await driver.select().from('rc_category').whereIn('Id', ids).asRaw<Array<{ Name: string }>>();

    expect(rows.map((r) => r.Name).sort()).to.deep.eq(['a', 'a1']);
  });

  // The two probes below pin the server behaviour the refusals rest on.
  it('the server rejects WITH inside IN ( ... ), with or without the recursion option', async () => {
    const cte = 'WITH recursive_cte(Id) AS ( SELECT Id FROM rc_category WHERE Id = 2 UNION ALL SELECT c.Id FROM rc_category c INNER JOIN recursive_cte r ON c.parent_id = r.Id ) SELECT * FROM recursive_cte';

    expect(await failure(`SELECT * FROM rc_category WHERE Id IN ( ${cte} OPTION (MAXRECURSION 1000) )`)).to.match(/Incorrect syntax near the keyword 'WITH'/i);
    expect(await failure(`SELECT * FROM rc_category WHERE Id IN ( ${cte} )`)).to.match(/Incorrect syntax near the keyword 'WITH'/i);
  });

  it('the server rejects the recursion option in a view, and a query over a view without it fails past 100 levels unless it sets its own option', async () => {
    const cte = `WITH recursive_cte(Id) AS ( SELECT Id FROM rc_chain WHERE Id = ${CHAIN - 149} UNION ALL SELECT c.Id FROM rc_chain c INNER JOIN recursive_cte r ON c.parent_id = r.Id ) SELECT * FROM recursive_cte`;

    expect(await failure(`CREATE VIEW rc_chain_tree_option AS ${cte} OPTION (MAXRECURSION 1000)`)).to.match(/Incorrect syntax near the keyword 'OPTION'/i);
    expect(await failure(`CREATE VIEW rc_chain_tree AS ${cte}`)).to.eq('accepted');
    expect(await failure('SELECT * FROM rc_chain_tree')).to.match(/maximum recursion 100 has been exhausted/);
    expect(await failure('SELECT * FROM rc_chain_tree OPTION (MAXRECURSION 1000)')).to.eq('accepted');
  });
});
