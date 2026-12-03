/**
 * Model queries of a connection that sets `Database` and no `Options.Schema`, against a live SQL Server
 * ( docker compose --profile test up -d mssql ). Without a server the suite prints one line and is skipped;
 * ORM_TEST_REQUIRE_MSSQL=1 makes a missing server fail it.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Connection, HasMany, Model, ModelBase, Orm, Primary, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import mssql from 'mssql';
import 'mocha';
import { MsSqlOrmDriver } from '../src/index.js';

const OWN = 'v4_ox_59_own';
const OTHER = 'v4_ox_59_other';
const CONNECTION = 'mssql-database-without-schema';
const SERVER = { Host: 'localhost', User: 'sa', Password: 'yourStrong(!)Password' };

const dropDatabase = (name: string) => `IF DB_ID(N'${name}') IS NOT NULL DROP DATABASE [${name}]`;

class NoSchemaConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-mssql', Name: CONNECTION, Database: OWN, ...SERVER, Options: { TrustServerCertificate: true } }] },
      },
      (target: unknown, source: unknown) => (Array.isArray(target) ? target.concat(source) : undefined),
    );
  }
}

@Connection(CONNECTION)
@Model('dq_owner')
class DqOwner extends ModelBase<DqOwner> {
  @Primary()
  public Id: number;

  public Name: string;

  @HasMany('DqItem', { foreignKey: 'owner_id' })
  public Items: Relation<DqItem, DqOwner>;
}

@Connection(CONNECTION)
@Model('dq_item')
class DqItem extends ModelBase<DqItem> {
  @Primary()
  public Id: number;

  public Name: string;
}

const run = async (database: string, statement: string) => {
  const pool = await new mssql.ConnectionPool({ server: SERVER.Host, user: SERVER.User, password: SERVER.Password, database, options: { trustServerCertificate: true } }).connect();
  try {
    await pool.request().query(statement);
  } finally {
    await pool.close();
  }
};

describe('mssql model queries without Options.Schema (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  const created: string[] = [];

  const names = async () => (await DqOwner.query().orderBy('Id')).map((o) => o.Name);

  before(async function () {
    try {
      await run('master', `${dropDatabase(OWN)}; CREATE DATABASE [${OWN}]`);
      created.push(OWN);
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') {
        throw err;
      }

      console.warn(`      MSSQL at localhost is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead): ${(err as Error).message}`);
      this.skip();
    }

    await run('master', `${dropDatabase(OTHER)}; CREATE DATABASE [${OTHER}]`);
    created.push(OTHER);

    for (const name of [OWN, OTHER]) {
      await run(name, 'CREATE TABLE dq_owner (Id INT IDENTITY(1,1) PRIMARY KEY, Name NVARCHAR(40) NOT NULL); CREATE TABLE dq_item (Id INT IDENTITY(1,1) PRIMARY KEY, owner_id INT NOT NULL, Name NVARCHAR(40) NOT NULL)');
      await run(name, `INSERT INTO dq_owner (Name) VALUES (N'${name}'); INSERT INTO dq_item (owner_id, Name) VALUES (1, N'item of ${name}')`);
    }

    DI.clearCache();
    DI.register(NoSchemaConf).as(Configuration);
    DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
    orm = await DI.resolve(Orm);
  });

  after(async () => {
    try {
      await orm?.dispose();
    } finally {
      for (const name of created.reverse()) {
        await run('master', dropDatabase(name));
      }
      DI.unregister(NoSchemaConf);
      DI.clearCache();
    }
  });

  it('selects, inserts, updates and deletes through the model', async () => {
    expect(await names()).to.deep.eq([OWN]);

    await DqOwner.insert({ Name: 'added' });
    expect(await names()).to.deep.eq([OWN, 'added']);

    await DqOwner.update({ Name: 'renamed' }).where('Name', 'added');
    expect(await names()).to.deep.eq([OWN, 'renamed']);

    await DqOwner.destroy().where('Name', 'renamed');
    expect(await names()).to.deep.eq([OWN]);
  });

  it('populates a has-many relation', async () => {
    const owners = await DqOwner.query().populate('Items');
    expect(owners.map((o) => [o.Name, [...o.Items].map((i) => i.Name)])).to.deep.eq([[OWN, [`item of ${OWN}`]]]);
  });

  it('reads another database of the server', async () => {
    const rows = await orm!.Connections.get(CONNECTION)!.select().from('dq_owner').database(OTHER).columns(['Name']).asRaw<Array<{ Name: string }>>();
    expect(rows.map((r) => r.Name)).to.deep.eq([OTHER]);
  });
});
