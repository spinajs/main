import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { BelongsTo, Connection, HasMany, HasManyToMany, Migration, Model, ModelBase, Orm, OrmMigration, Primary } from '@spinajs/orm';
import type { OrmDriver, Relation, SingleRelation } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import '@spinajs/log';
import '../src/index.js';

export class FixtureConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      db: {
        DefaultConnection: 'sqlite',
        Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }],
      },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    };
  }
}

@Connection('sqlite')
@Model('co_client')
export class CoClient extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  @HasMany('CoOrder', { foreignKey: 'client_id', primaryKey: 'Id' })
  public Orders: Relation<CoOrder, CoClient>;
}

@Connection('sqlite')
@Model('co_tag')
export class CoTag extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('co_order_tag')
export class CoOrderTag extends ModelBase {
  @Primary()
  public Id: number;

  public order_id: number;

  public tag_id: number;
}

@Connection('sqlite')
@Model('co_order')
export class CoOrder extends ModelBase {
  @Primary()
  public Id: number;

  public Total: number;

  public client_id: number;

  @BelongsTo(CoClient, 'client_id', 'Id')
  public Client: SingleRelation<CoClient>;

  @HasMany('CoOrderItem', { foreignKey: 'order_id', primaryKey: 'Id' })
  public Items: Relation<CoOrderItem, CoOrder>;

  @HasManyToMany(CoOrderTag, CoTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'order_id' })
  public Tags: Relation<CoTag, CoOrder>;
}

@Connection('sqlite')
@Model('co_order_item')
export class CoOrderItem extends ModelBase {
  @Primary()
  public Id: number;

  public Sku: string;

  public order_id: number;
}

@Connection('sqlite')
@Model('co_node')
export class CoNode extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public parent_id: number;

  @BelongsTo('CoNode', 'parent_id', 'Id')
  public Parent: SingleRelation<CoNode>;
}

@Migration('sqlite')
export class CacheOrmFixture_2026_12_08_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('co_client', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name');
    });
    await connection.schema().createTable('co_tag', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name');
    });
    await connection.schema().createTable('co_order_tag', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.int('order_id');
      table.int('tag_id');
    });
    await connection.schema().createTable('co_order', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.int('Total');
      table.int('client_id');
    });
    await connection.schema().createTable('co_order_item', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Sku');
      table.int('order_id');
    });
    await connection.schema().createTable('co_node', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name');
      table.int('parent_id');
    });
  }

  public async down(): Promise<void> {}
}

let registered = false;

/** A fresh in-memory database with the fixture tables; the cache-orm extension is installed by the Orm it boots. */
export async function bootFixture(): Promise<Orm> {
  if (!registered) {
    DI.setESMModuleSupport();
    DI.register(FixtureConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    registered = true;
  }
  for (const bootstrapper of await DI.resolve(Array.ofType(Bootstrapper))) await bootstrapper.bootstrap();
  const { orm } = await migrateTestDatabase();
  return orm;
}

export function sqlite(): OrmDriver {
  const driver = DI.get(Orm)?.Connections.get('sqlite');
  if (driver === undefined) throw new Error('the fixture Orm is not booted');
  return driver;
}
