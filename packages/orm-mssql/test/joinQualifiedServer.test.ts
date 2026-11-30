/**
 * Joins of model queries against a live SQL Server ( docker compose --profile test up -d mssql ). Without a server the
 * suite prints one line and is skipped; ORM_TEST_REQUIRE_MSSQL=1 makes a missing server fail it.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { BelongsTo, Connection, HasManyToMany, Model, ModelBase, Orm, Primary, Relation, SingleRelation } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import mssql from 'mssql';
import 'mocha';
import { MsSqlOrmDriver } from '../src/index.js';

const OWN = 'v4_ox_63_own';
const OTHER = 'v4_ox_63_other';
const SERVER = { Host: 'localhost', User: 'sa', Password: 'yourStrong(!)Password' };

const dropDatabase = (name: string) => `IF DB_ID(N'${name}') IS NOT NULL DROP DATABASE [${name}]`;

class JoinServerConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: {
          StrictTableCheck: false,
          Connections: [
            { Driver: 'orm-driver-mssql', Name: 'mssql-join-own', Database: OWN, ...SERVER, Options: { TrustServerCertificate: true } },
            { Driver: 'orm-driver-mssql', Name: 'mssql-join-own-dbo', Database: OWN, ...SERVER, Options: { TrustServerCertificate: true, Schema: 'dbo' } },
            { Driver: 'orm-driver-mssql', Name: 'mssql-join-own-s2', Database: OWN, ...SERVER, Options: { TrustServerCertificate: true, Schema: 's2' } },
            { Driver: 'orm-driver-mssql', Name: 'mssql-join-other', Database: OTHER, ...SERVER, Options: { TrustServerCertificate: true } },
          ],
        },
      },
      (target: unknown, source: unknown) => (Array.isArray(target) ? target.concat(source) : undefined),
    );
  }
}

@Connection('mssql-join-other')
@Model('jq_ext')
class JqExt extends ModelBase<JqExt> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('mssql-join-own')
@Model('jq_account')
class JqAccount extends ModelBase<JqAccount> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('mssql-join-own')
@Model('jq_owner')
class JqOwner extends ModelBase<JqOwner> {
  @Primary()
  public Id: number;

  public Name: string;

  @BelongsTo(JqAccount, 'account_id')
  public Account: SingleRelation<JqAccount>;
}

@Connection('mssql-join-own')
@Model('jq_node')
class JqNode extends ModelBase<JqNode> {
  @Primary()
  public Id: number;

  public Name: string;

  @BelongsTo('JqNode', 'parent_id')
  public Parent: SingleRelation<JqNode>;
}

@Connection('mssql-join-own')
@Model('jq_tag')
class JqTag extends ModelBase<JqTag> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('mssql-join-own')
@Model('jq_item_tag')
class JqItemTag extends ModelBase<JqItemTag> {
  @Primary()
  public Id: number;

  public item_id: number;

  public tag_id: number;
}

@Connection('mssql-join-own')
@Model('jq_item')
class JqItem extends ModelBase<JqItem> {
  @Primary()
  public Id: number;

  public Name: string;

  @BelongsTo(JqOwner, 'owner_id')
  public Owner: SingleRelation<JqOwner>;

  @BelongsTo(JqExt, 'ext_id')
  public Ext: SingleRelation<JqExt>;

  @HasManyToMany(JqItemTag, JqTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'item_id' })
  public Tags: Relation<JqTag, JqItem>;
}

@Connection('mssql-join-own-dbo')
@Model('jq_owner')
class JqOwnerDbo extends ModelBase<JqOwnerDbo> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('mssql-join-own-dbo')
@Model('jq_item')
class JqItemDbo extends ModelBase<JqItemDbo> {
  @Primary()
  public Id: number;

  public Name: string;

  @BelongsTo(JqOwnerDbo, 'owner_id')
  public Owner: SingleRelation<JqOwnerDbo>;
}

@Connection('mssql-join-own-s2')
@Model('jq_owner')
class JqOwnerS2 extends ModelBase<JqOwnerS2> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('mssql-join-own-s2')
@Model('jq_item')
class JqItemS2 extends ModelBase<JqItemS2> {
  @Primary()
  public Id: number;

  public Name: string;

  @BelongsTo(JqOwnerS2, 'owner_id')
  public Owner: SingleRelation<JqOwnerS2>;
}

const run = async (database: string, statement: string) => {
  const pool = await new mssql.ConnectionPool({ server: SERVER.Host, user: SERVER.User, password: SERVER.Password, database, options: { trustServerCertificate: true } }).connect();
  try {
    await pool.request().query(statement);
  } finally {
    await pool.close();
  }
};

describe('mssql joins of model queries (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  const created: string[] = [];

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

    await run(OTHER, "CREATE TABLE jq_ext (Id INT PRIMARY KEY, Name NVARCHAR(40) NOT NULL); INSERT INTO jq_ext VALUES (5, N'ext in other')");
    await run(
      OWN,
      'CREATE TABLE jq_account (Id INT PRIMARY KEY, Name NVARCHAR(40) NOT NULL); CREATE TABLE jq_owner (Id INT PRIMARY KEY, Name NVARCHAR(40) NOT NULL, account_id INT NULL); ' +
        'CREATE TABLE jq_item (Id INT PRIMARY KEY, owner_id INT NULL, ext_id INT NULL, Name NVARCHAR(40) NOT NULL); ' +
        'CREATE TABLE jq_tag (Id INT PRIMARY KEY, Name NVARCHAR(40) NOT NULL); CREATE TABLE jq_item_tag (Id INT PRIMARY KEY, item_id INT NOT NULL, tag_id INT NOT NULL); ' +
        'CREATE TABLE jq_node (Id INT PRIMARY KEY, parent_id INT NULL, Name NVARCHAR(40) NOT NULL)',
    );
    await run(
      OWN,
      "INSERT INTO jq_account VALUES (1, N'account'); INSERT INTO jq_owner VALUES (1, N'owner', 1), (2, N'other owner', NULL); " +
        "INSERT INTO jq_item VALUES (10, 1, 5, N'first'), (11, 2, NULL, N'second'); " +
        "INSERT INTO jq_tag VALUES (7, N'red'), (8, N'blue'); INSERT INTO jq_item_tag VALUES (1, 10, 7), (2, 10, 8); " +
        "INSERT INTO jq_node VALUES (1, NULL, N'root'), (2, 1, N'child')",
    );
    // the same table names in a second schema, with other rows: a join that names dbo reads the wrong owner
    await run(OWN, 'CREATE SCHEMA s2');
    await run(OWN, 'CREATE TABLE s2.jq_owner (Id INT PRIMARY KEY, Name NVARCHAR(40) NOT NULL); CREATE TABLE s2.jq_item (Id INT PRIMARY KEY, owner_id INT NULL, Name NVARCHAR(40) NOT NULL)');
    await run(OWN, "INSERT INTO s2.jq_owner VALUES (1, N's2 owner'); INSERT INTO s2.jq_item VALUES (20, 1, N's2 item')");

    DI.clearCache();
    DI.register(JoinServerConf).as(Configuration);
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
      DI.unregister(JoinServerConf);
      DI.clearCache();
    }
  });

  const byName = (a: unknown[], b: unknown[]) => String(a[0]).localeCompare(String(b[0]));

  it('populates a belongs-to relation on a connection without a schema', async () => {
    const items = await JqItem.query().populate('Owner');
    expect(items.map((i) => [i.Name, i.Owner.Value?.Name ?? null]).sort(byName)).to.deep.eq([
      ['first', 'owner'],
      ['second', 'other owner'],
    ]);
  });

  it('populates a belongs-to relation on a connection with a schema', async () => {
    const items = await JqItemDbo.query().populate('Owner');
    expect(items.map((i) => [i.Name, i.Owner.Value?.Name ?? null]).sort(byName)).to.deep.eq([
      ['first', 'owner'],
      ['second', 'other owner'],
    ]);
  });

  it('populates a belongs-to relation on a connection with a schema other than dbo', async () => {
    const items = await JqItemS2.query().populate('Owner');
    expect(items.map((i) => [i.Name, i.Owner.Value?.Name ?? null])).to.deep.eq([['s2 item', 's2 owner']]);
  });

  it('joins a model of another database of the server', async () => {
    const items = await JqItem.query().populate('Ext');
    expect(items.map((i) => [i.Name, i.Ext.Value?.Name ?? null]).sort(byName)).to.deep.eq([
      ['first', 'ext in other'],
      ['second', null],
    ]);
  });

  it('populates a self-referencing belongs-to relation', async () => {
    const nodes = await JqNode.query().populate('Parent');
    expect(nodes.map((n) => [n.Name, n.Parent.Value?.Name ?? null]).sort(byName)).to.deep.eq([
      ['child', 'root'],
      ['root', null],
    ]);
  });

  it('populates a belongs-to relation nested in a belongs-to relation', async () => {
    const items = await JqItem.query().populate('Owner', function () {
      this.populate('Account');
    });
    expect(items.map((i) => [i.Name, i.Owner.Value?.Name ?? null, i.Owner.Value?.Account.Value?.Name ?? null]).sort(byName)).to.deep.eq([
      ['first', 'owner', 'account'],
      ['second', 'other owner', null],
    ]);
  });

  it('populates a many-to-many relation through its junction', async () => {
    const items = await JqItem.query().populate('Tags');
    expect(items.map((i) => [i.Name, [...i.Tags].map((t) => t.Name).sort()]).sort(byName)).to.deep.eq([
      ['first', ['blue', 'red']],
      ['second', []],
    ]);
  });

  it('joins with a condition from the callback', async () => {
    const items = await JqItem.query().innerJoin('Owner', function () {
      this.where('Name', 'owner');
    });
    // SELECT * over two tables returns both Name columns, so only the count is read
    expect(items).to.have.length(1);
  });
});
