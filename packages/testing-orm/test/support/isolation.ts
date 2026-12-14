import { NotSupported } from '@spinajs/exceptions';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
// Relation and SingleRelation are value imports: the relation decorators read the property type from the metadata.
import { BelongsTo, ColumnMethodStatement, Connection, DeleteQueryBuilder, DiscriminationMap, HasMany, InsertQueryBuilder, JoinMethod, Migration, Model, ModelBase, OrmMigration, Primary, QueryMiddleware, Relation, SelectQueryBuilder, SingleRelation, UpdateQueryBuilder, extractModelDescriptor } from '@spinajs/orm';
import type { IQueryJoin, Orm, OrmDriver, QueryBuilder } from '@spinajs/orm';
import '@spinajs/orm-sqlite';
import { currentTenant } from '@spinajs/tenancy';
import { createTestApp } from '@spinajs/testing';

import { createTestDatabase } from '../../src/index.js';

declare module '@spinajs/orm' {
  interface BuilderContext {
    /** Set by confineSelectsFor() on a sub-select it leaves alone. */
    isoUnconfined?: true;
  }
}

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

  @HasMany('IsoItem', { foreignKey: 'parent_id' })
  public Items: Relation<IsoItem, IsoParent>;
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

/** Its parent_id is named only by IsoParent.Items: no belongs-to of its own. */
@Connection(ISO_CONNECTION)
@Model('iso_item')
export class IsoItem extends ModelBase<IsoItem> {
  @Primary()
  public Id: number;

  public tenant_id: string;

  public parent_id: number;
}

/** Belongs to a parent by its label, not by its key. */
@Connection(ISO_CONNECTION)
@Model('iso_note')
export class IsoNote extends ModelBase<IsoNote> {
  @Primary()
  public Id: number;

  public tenant_id: string;

  public body: string;

  public parent_label: string;

  @BelongsTo('IsoParent', 'parent_label', 'label')
  public Parent: SingleRelation<IsoParent>;
}

/** Nothing but a key and a tenant: no column a write could set. */
@Connection(ISO_CONNECTION)
@Model('iso_tag')
export class IsoTag extends ModelBase<IsoTag> {
  @Primary()
  public Id: number;

  public tenant_id: string;
}

@Migration(ISO_CONNECTION)
export class TestingOrmIsolation_2026_12_08_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('iso_parent', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.string('label', 32).notNull();
    });
    // Per tenant, as multi-tenant schemas key their natural keys; no column flag shows an index of two columns.
    await connection.index().table('iso_parent').name('iso_parent_tenant_label').unique().columns(['tenant_id', 'label']);
    await connection.schema().createTable('iso_child', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.string('note', 32).notNull();
      t.int('parent_id').notNull();
      t.foreignKey('parent_id').references('iso_parent', 'Id');
    });
    await connection.schema().createTable('iso_note', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.string('body', 32).notNull();
      t.string('parent_label', 32).notNull();
    });
    await connection.schema().createTable('iso_item', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.int('parent_id').notNull();
    });
    await connection.schema().createTable('iso_tag', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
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

export const ISO_NOTE = { model: IsoNote, table: 'iso_note', column: 'tenant_id' } as const;

export const ISO_ITEM = { model: IsoItem, table: 'iso_item', column: 'tenant_id' } as const;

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

export const ISO_TAG = { model: IsoTag, table: 'iso_tag', column: 'tenant_id' } as const;

export async function isoTagRows(tenant: string, size: number): Promise<void> {
  for (let i = 0; i < size; i++) await IsoTag.insert({ tenant_id: tenant });
}

/** isoRows() and a note on each parent. */
export async function isoNoteRows(tenant: string, size: number): Promise<void> {
  await isoRows(tenant, size);
  for (let i = 0; i < size; i++) await IsoNote.insert({ tenant_id: tenant, body: `${tenant}-n${i}`, parent_label: `${tenant}-p${i}` });
}

/** One parent and two items per unit. */
export async function isoItemRows(tenant: string, size: number): Promise<void> {
  for (let i = 0; i < size; i++) {
    await IsoParent.insert({ tenant_id: tenant, label: `${tenant}-p${i}` });
    const [parent] = await IsoParent.where('label', `${tenant}-p${i}`);
    await IsoItem.insert([
      { tenant_id: tenant, parent_id: parent.Id },
      { tenant_id: tenant, parent_id: parent.Id },
    ]);
  }
}

/** Parents labelled 'special' only, so every parent row is hydrated as IsoSpecialParent. */
export async function specialParentRows(tenant: string, size: number): Promise<void> {
  if (size > 0) await IsoParent.insert({ tenant_id: tenant, label: 'special' });
}

const tableOf = (model: object | undefined): string | undefined => (model === undefined ? undefined : extractModelDescriptor(model)?.TableName);

const tablesOf = (names: readonly string[]): readonly string[] => [...ISOLATED, ISO_TAG, ISO_NOTE, ISO_ITEM].filter((entry) => names.includes(entry.model.name)).map((entry) => entry.table);

const onTables = (query: QueryBuilder, tables: readonly string[]): boolean => {
  const table = tableOf(query.Model) ?? query.Table;
  return typeof table === 'string' && tables.includes(table);
};

/** Adds the tenant condition as a Scope statement: it compiles ANDed with the caller's conditions as one group, so an orWhere cannot leave it. */
function scope(query: SelectQueryBuilder | UpdateQueryBuilder<unknown> | DeleteQueryBuilder<unknown>, tenant: string): void {
  query.where('tenant_id', tenant);
  const condition = query.Statements.at(-1);
  if (condition !== undefined) condition.Scope = true;
}

/** What confineSelectsFor() does with a join onto a confined table: confine its ON, leave it, or refuse an inner join and leave a left one. */
export type JoinHandling = 'confine' | 'leave' | 'refuse-inner';

/**
 * Confines a select of the named models, and a select without a model of their tables, to the current tenant; and a
 * join onto one of their tables as `joins` says. The ORM runs the middlewares on a select it embeds in a condition
 * (whereExist) as well: with `subQueries` false such a select is left alone. Writes are left alone.
 */
export function confineSelectsFor(names: readonly string[], joins: JoinHandling = 'confine', subQueries = true): Class<QueryMiddleware> {
  const tables = tablesOf(names);
  return class ConfineSelectsForTest extends QueryMiddleware {
    public beforeQueryExecution(query: QueryBuilder): void {
      const tenant = currentTenant();
      if (tenant === undefined || !(query instanceof SelectQueryBuilder) || query.Context.isoUnconfined === true) return;
      // The outer select's hooks run before those of the selects it embeds.
      for (const { SubQuery } of subQueries ? [] : query.Statements) {
        if (SubQuery !== undefined) SubQuery.Context.isoUnconfined = true;
      }
      if (onTables(query, tables)) scope(query, tenant.id);
    }

    public onJoin(join: IQueryJoin): void {
      const tenant = currentTenant();
      if (tenant === undefined || !tables.includes(join.table) || joins === 'leave') return;
      if (joins === 'refuse-inner' && join.method === JoinMethod.INNER) throw new NotSupported('inner join refused for the test');
      if (joins === 'confine') join.on(function () { this.where('tenant_id', tenant.id); });
    }
  };
}

/** Confines selects like confineSelectsFor(), but by the tenant alone: the caller's conditions are dropped. */
export function confineDroppingConditionsFor(names: readonly string[]): Class<QueryMiddleware> {
  const tables = tablesOf(names);
  return class ConfineDroppingConditionsForTest extends QueryMiddleware {
    public beforeQueryExecution(query: QueryBuilder): void {
      const tenant = currentTenant();
      if (tenant === undefined || !(query instanceof SelectQueryBuilder) || !onTables(query, tables)) return;
      query.clearWhere().where('tenant_id', tenant.id);
    }
  };
}

/**
 * Confines updates and deletes of the named models' tables to the current tenant, stamps it on inserts and refuses an
 * upsert. With `condition` 'first' the tenant condition goes in front of the caller's, ungrouped, so an orWhere escapes it.
 * With `tenantColumn` 'write' an update may set the tenant column, else it is refused.
 */
export function confineWritesFor(names: readonly string[], condition: 'grouped' | 'first' = 'grouped', tenantColumn: 'refuse' | 'write' = 'refuse'): Class<QueryMiddleware> {
  const tables = tablesOf(names);
  return class ConfineWritesForTest extends QueryMiddleware {
    public beforeQueryExecution(query: QueryBuilder): void {
      const tenant = currentTenant();
      if (tenant === undefined || !onTables(query, tables)) return;
      if (query instanceof InsertQueryBuilder) {
        if (query.Update) throw new NotSupported('upsert refused for the test');
        query.forceColumn('tenant_id', tenant.id);
        return;
      }
      if (query instanceof UpdateQueryBuilder && tenantColumn === 'refuse' && 'tenant_id' in query.Value) throw new NotSupported('tenant column update refused for the test');
      if ((query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder) && condition === 'grouped') {
        scope(query, tenant.id);
      } else if (query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder) {
        query.where('tenant_id', tenant.id);
        const statement = query.Statements.pop();
        if (statement !== undefined) query.Statements.unshift(statement);
      }
    }
  };
}

/** Refuses an insert into iso_child or iso_item whose parent_id names no parent the current tenant can read. */
export class RefuseForeignParentForTest extends QueryMiddleware {
  public async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    if (!(query instanceof InsertQueryBuilder) || !onTables(query, ['iso_child', 'iso_item']) || currentTenant() === undefined) return;
    const keys = query.getColumnValues('parent_id');
    const own = await IsoParent.query().whereIn('Id', keys);
    if (own.length < new Set(keys).size) throw new NotSupported('a parent of another tenant refused for the test');
  }
}

/** Refuses an update built through a model; one built on the driver runs. */
export class RefuseModelUpdatesForTest extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (query instanceof UpdateQueryBuilder && query.Model !== undefined) throw new NotSupported('model update refused for the test');
  }
}

export class RefuseCountsForTest extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (query instanceof SelectQueryBuilder && query.getColumns().some((column) => column instanceof ColumnMethodStatement)) {
      throw new NotSupported('count refused for the test');
    }
  }
}

/** Refuses a count with a message that names its table: one kind, a refusal per table. */
export class RefuseCountsByTableForTest extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (query instanceof SelectQueryBuilder && query.getColumns().some((column) => column instanceof ColumnMethodStatement)) {
      throw new NotSupported(`count on ${tableOf(query.Model) ?? String(query.Table)} refused for the test`);
    }
  }
}

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

/** A fresh migrated :memory: app with `middlewares` registered, disposed after `fn`. SQLite here enforces no foreign key. */
export async function withIsolationApp<T>(middlewares: ReadonlyArray<Class<QueryMiddleware>>, fn: (orm: Orm) => Promise<T>, dialect: 'sqlite' | 'pglite' = 'sqlite'): Promise<T> {
  const db = await createTestDatabase({ dialect, connection: ISO_CONNECTION });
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
