import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Connection, HasMany, Model, ModelBase, Orm, Primary, Recursive, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import 'mocha';
import pg from 'pg';
import * as sinon from 'sinon';

import { PostgresOrmDriver } from '../../src/index.js';
import { PGLITE } from './pglite-mode.js';
import { PG_SERVER } from './support.js';

const DATABASE = 'v4_ox_77b_pg';
const SCHEMA = 'app';
const CONNECTION = 'pg-recursive-cte-columns';
const TABLE_COLUMNS = ['Id', 'Name', 'parent_id'];

class RecursiveColumnsPgConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: {
          StrictTableCheck: false,
          MigrationCheck: 'off',
          Migration: { Startup: false },
          Connections: [{ Driver: 'orm-driver-postgres', Name: CONNECTION, ...PG_SERVER, Database: DATABASE, Options: { Schema: SCHEMA } }],
        },
      },
      (target: unknown, source: unknown) => (Array.isArray(target) ? target.concat(source) : undefined),
    );
  }
}

/** Its table is created after the Orm boots and never reflected, so its descriptor has no columns. */
@Connection(CONNECTION)
@Model('rc_bare')
class PgRcBare extends ModelBase<PgRcBare> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('PgRcBare', { foreignKey: 'parent_id' })
  public Children: Relation<PgRcBare, PgRcBare>;
}

const names = (category: PgRcBare): string[] => [category.Name, ...[...category.Children].flatMap(names)];
const shapes = (rows: Array<Record<string, unknown>>) => rows.map((r) => Object.keys(r).sort());

async function onDatabase(database: string, sql: string): Promise<void> {
  const client = new pg.Client({ host: PG_SERVER.Host, port: PG_SERVER.Port, user: PG_SERVER.User, password: PG_SERVER.Password, database, connectionTimeoutMillis: 3000 });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

describe('postgres recursive CTE without selected columns (integration)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  let created = false;

  before(async function () {
    // creates and drops a database through an admin session
    if (PGLITE) {
      this.skip();
    }

    await onDatabase('postgres', `CREATE DATABASE "${DATABASE}"`);
    created = true;
    await onDatabase(DATABASE, `CREATE SCHEMA "${SCHEMA}"`);

    DI.clearCache();
    DI.register(RecursiveColumnsPgConf).as(Configuration);
    DI.register(PostgresOrmDriver).as('orm-driver-postgres');
    orm = await DI.resolve(Orm);

    await onDatabase(DATABASE, `CREATE TABLE "${SCHEMA}"."rc_bare" ("Id" INT PRIMARY KEY, "parent_id" INT NULL, "Name" VARCHAR(20) NOT NULL)`);
    await onDatabase(DATABASE, `INSERT INTO "${SCHEMA}"."rc_bare" VALUES (1, NULL, 'root'), (2, 1, 'a'), (3, 1, 'b'), (4, 2, 'a1'), (5, NULL, 'other root')`);
  });

  afterEach(() => {
    sinon.restore();
  });

  after(async () => {
    try {
      await orm?.dispose();
    } finally {
      DI.unregister(RecursiveColumnsPgConf);
      DI.clearCache();
      if (created) {
        await onDatabase('postgres', `DROP DATABASE IF EXISTS "${DATABASE}"`);
      }
    }
  });

  it('walks a tree with withRecursive() and no selected column, rows of the table columns only', async () => {
    const rows = await orm!.Connections.get(CONNECTION)!.select().from('rc_bare').withRecursive('parent_id', 'Id').where('Id', 1).asRaw<Array<Record<string, unknown>>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([1, 2, 3, 4]);
    expect(shapes(rows)).to.deep.eq(rows.map(() => TABLE_COLUMNS));
  });

  it('populates a @Recursive() relation of a model whose table info is empty', async () => {
    const driver = orm!.Connections.get(CONNECTION) as PostgresOrmDriver;
    const spy = sinon.spy(driver, 'executeOnDb');

    const roots = await PgRcBare.query().where('Id', 1).populate('Children');

    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
    const index = spy.args.findIndex((a) => typeof a[0] === 'string' && a[0].startsWith('WITH RECURSIVE'));
    expect(index, 'a recursive statement was sent').to.be.greaterThan(-1);
    const rows = (await spy.returnValues.at(index)) as Array<Record<string, unknown>>;
    expect(shapes(rows)).to.deep.eq(rows.map(() => TABLE_COLUMNS));
  });
});
