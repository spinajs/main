import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Connection, HasMany, Model, ModelBase, Orm, Primary, Recursive, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import 'mocha';
import pg from 'pg';

import { PostgresOrmDriver } from '../../src/index.js';
import { PGLITE } from './pglite-mode.js';
import { PG_SERVER } from './support.js';

const DATABASE = 'v4_ox_77a_pg';
const SCHEMA = 'app';
const CONNECTION = 'pg-recursive-cte';

class RecursivePgConf extends FrameworkConfiguration {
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

@Connection(CONNECTION)
@Model('rc_category')
class PgRcCategory extends ModelBase<PgRcCategory> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('PgRcCategory', { foreignKey: 'parent_id' })
  public Children: Relation<PgRcCategory, PgRcCategory>;
}

const names = (category: PgRcCategory): string[] => [category.Name, ...[...category.Children].flatMap(names)];

async function onDatabase(database: string, sql: string): Promise<void> {
  const client = new pg.Client({ host: PG_SERVER.Host, port: PG_SERVER.Port, user: PG_SERVER.User, password: PG_SERVER.Password, database, connectionTimeoutMillis: 3000 });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

describe('postgres recursive CTE on a connection with a schema (integration)', function () {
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
    await onDatabase(DATABASE, `CREATE TABLE "${SCHEMA}"."rc_category" ("Id" INT PRIMARY KEY, "parent_id" INT NULL, "Name" VARCHAR(20) NOT NULL)`);
    await onDatabase(DATABASE, `INSERT INTO "${SCHEMA}"."rc_category" VALUES (1, NULL, 'root'), (2, 1, 'a'), (3, 1, 'b'), (4, 2, 'a1'), (5, NULL, 'other root')`);

    DI.clearCache();
    DI.register(RecursivePgConf).as(Configuration);
    DI.register(PostgresOrmDriver).as('orm-driver-postgres');
    orm = await DI.resolve(Orm);
  });

  after(async () => {
    try {
      await orm?.dispose();
    } finally {
      DI.unregister(RecursivePgConf);
      DI.clearCache();
      if (created) {
        await onDatabase('postgres', `DROP DATABASE IF EXISTS "${DATABASE}"`);
      }
    }
  });

  it('walks a tree with withRecursive()', async () => {
    const rows = await orm!.Connections.get(CONNECTION)!.select().from('rc_category').columns(['Id', 'parent_id', 'Name']).withRecursive('parent_id', 'Id').where('Id', 1).asRaw<Array<{ Id: number }>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([1, 2, 3, 4]);
  });

  it('populates a @Recursive() relation', async () => {
    const roots = await PgRcCategory.query().where('Id', 1).populate('Children');

    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
  });
});
