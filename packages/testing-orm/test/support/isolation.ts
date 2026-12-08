import { NotSupported } from '@spinajs/exceptions';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
// Relation and SingleRelation are value imports: the relation decorators read the property type from the metadata.
import { BelongsTo, ColumnMethodStatement, Connection, DiscriminationMap, HasMany, JoinMethod, Migration, Model, ModelBase, OrmMigration, Primary, QueryMiddleware, Relation, SelectQueryBuilder, SingleRelation, extractModelDescriptor } from '@spinajs/orm';
import type { IQueryJoin, Orm, OrmDriver, QueryBuilder } from '@spinajs/orm';
import '@spinajs/orm-sqlite';
import { currentTenant } from '@spinajs/tenancy';
import { createTestApp } from '@spinajs/testing';

import { createTestDatabase } from '../../src/index.js';

export const ISO_CONNECTION = 'iso';

/** A row of iso_parent labelled 'special' is hydrated as this class, not as IsoParent. */
@Connection(ISO_CONNECTION)
@Model('iso_parent')
export class IsoSpecialParent extends ModelBase<IsoSpecialParent> {
  @Primary()
  public Id: number;

  public tenant_id: string;

  public label: string;
}

@Connection(ISO_CONNECTION)
@Model('iso_parent')
@DiscriminationMap('label', [{ Key: 'special', Value: IsoSpecialParent }])
export class IsoParent extends ModelBase<IsoParent> {
  @Primary()
  public Id: number;

  public tenant_id: string;

  public label: string;

  @HasMany('IsoChild', { foreignKey: 'parent_id' })
  public Children: Relation<IsoChild, IsoParent>;
}

@Connection(ISO_CONNECTION)
@Model('iso_child')
export class IsoChild extends ModelBase<IsoChild> {
  @Primary()
  public Id: number;

  public tenant_id: string;

  public note: string;

  public parent_id: number;

  @BelongsTo('IsoParent', 'parent_id')
  public Parent: SingleRelation<IsoParent>;
}

@Migration(ISO_CONNECTION)
export class TestingOrmIsolation_2026_12_08_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('iso_parent', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.string('label', 32).notNull();
    });
    await connection.schema().createTable('iso_child', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.string('note', 32).notNull();
      t.int('parent_id').notNull();
    });
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

export const ISOLATED = [
  { model: IsoParent, table: 'iso_parent', column: 'tenant_id' },
  { model: IsoChild, table: 'iso_child', column: 'tenant_id' },
] as const;

/** One parent and two children per unit, written with the tenant column set: no tenant layer stamps it here. */
export async function isoRows(tenant: string, size: number): Promise<void> {
  for (let i = 0; i < size; i++) {
    await IsoParent.insert({ tenant_id: tenant, label: `${tenant}-p${i}` });
    const [parent] = await IsoParent.where('label', `${tenant}-p${i}`);
    await IsoChild.insert([
      { tenant_id: tenant, note: `${tenant}-c${i}a`, parent_id: parent.Id },
      { tenant_id: tenant, note: `${tenant}-c${i}b`, parent_id: parent.Id },
    ]);
  }
}

/** Parents labelled 'special' only, so every parent row is hydrated as IsoSpecialParent. */
export async function specialParentRows(tenant: string, size: number): Promise<void> {
  for (let i = 0; i < size; i++) await IsoParent.insert({ tenant_id: tenant, label: 'special' });
}

const tableOf = (model: object | undefined): string | undefined => (model === undefined ? undefined : extractModelDescriptor(model)?.TableName);

/** What confineSelectsFor() does with a join onto a confined table: confine its ON, leave it, or refuse an inner join and leave a left one. */
export type JoinHandling = 'confine' | 'leave' | 'refuse-inner';

/**
 * Confines a select of the named models, and a select without a model of their tables, to the current tenant; and a
 * join onto one of their tables as `joins` says. Writes are left alone.
 */
export function confineSelectsFor(names: readonly string[], joins: JoinHandling = 'confine'): Class<QueryMiddleware> {
  const tables: readonly string[] = ISOLATED.filter((entry) => names.includes(entry.model.name)).map((entry) => entry.table);
  return class ConfineSelectsForTest extends QueryMiddleware {
    public beforeQueryExecution(query: QueryBuilder): void {
      const tenant = currentTenant();
      const table = tableOf(query.Model) ?? query.Table;
      if (tenant === undefined || !(query instanceof SelectQueryBuilder) || typeof table !== 'string' || !tables.includes(table)) return;
      query.where('tenant_id', tenant.id);
      const condition = query.Statements.at(-1);
      // A Scope statement compiles ANDed with the caller's conditions as one group, so an orWhere cannot leave it.
      if (condition !== undefined) condition.Scope = true;
    }

    public onJoin(join: IQueryJoin): void {
      const tenant = currentTenant();
      if (tenant === undefined || !tables.includes(join.table) || joins === 'leave') return;
      if (joins === 'refuse-inner') {
        if (join.method === JoinMethod.INNER) throw new NotSupported('inner join refused for the test');
        return;
      }
      join.on(function () {
        this.where('tenant_id', tenant.id);
      });
    }
  };
}

/** Confines selects like confineSelectsFor(), but by the tenant alone: the caller's conditions are dropped. */
export function confineDroppingConditionsFor(names: readonly string[]): Class<QueryMiddleware> {
  const tables: readonly string[] = ISOLATED.filter((entry) => names.includes(entry.model.name)).map((entry) => entry.table);
  return class ConfineDroppingConditionsForTest extends QueryMiddleware {
    public beforeQueryExecution(query: QueryBuilder): void {
      const tenant = currentTenant();
      const table = tableOf(query.Model) ?? query.Table;
      if (tenant === undefined || !(query instanceof SelectQueryBuilder) || typeof table !== 'string' || !tables.includes(table)) return;
      query.clearWhere().where('tenant_id', tenant.id);
    }
  };
}

export class RefuseCountsForTest extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (query instanceof SelectQueryBuilder && query.getColumns().some((column) => column instanceof ColumnMethodStatement)) {
      throw new NotSupported('count refused for the test');
    }
  }
}

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

/** A fresh migrated sqlite :memory: app with `middlewares` registered, disposed after `fn`. */
export async function withIsolationApp<T>(middlewares: ReadonlyArray<Class<QueryMiddleware>>, fn: (orm: Orm) => Promise<T>): Promise<T> {
  const db = await createTestDatabase({ dialect: 'sqlite', connection: ISO_CONNECTION });
  const app = await createTestApp({
    config: { logger: SILENT, db: { DefaultConnection: ISO_CONNECTION, StrictTableCheck: false, Connections: [db.config] } },
    register: (container) => {
      for (const middleware of middlewares) container.register(middleware).as(QueryMiddleware);
    },
  });
  try {
    return await fn(await db.migrate(app.container));
  } finally {
    await app.dispose();
  }
}
