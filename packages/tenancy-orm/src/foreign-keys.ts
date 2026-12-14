import { DI, isConstructor } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { InsertQueryBuilder, Orm, RawQuery, RelationType, SelectQueryBuilder, UpdateQueryBuilder, createQuery, extractModelDescriptor } from '@spinajs/orm';
import type { IRelationDescriptor, QueryBuilder } from '@spinajs/orm';
import { TenantMismatch } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

import type { TenantTarget } from './target.js';
import { verbOf } from './target.js';
import { TenantModels } from './tenant-models.js';
import type { TenantModelEntry } from './tenant-models.js';

/** A foreign key value the statement writes, with the tenant of the row it lands in. */
interface Written {
  readonly tenant: string;
  readonly value: unknown;
}

const READ_REASON = 'tenancy-orm: the tenant of a foreign key target';

function targetModelOf(relation: IRelationDescriptor): Class<unknown> | undefined {
  const target: unknown = relation.TargetModel;
  if (isConstructor(target)) return target;
  // a forward reference: `@ForwardBelongsTo(() => Model)`
  const resolved: unknown = typeof target === 'function' ? Reflect.apply(target, undefined, []) : undefined;
  return isConstructor(resolved) ? resolved : undefined;
}

function refuseRawValue(query: QueryBuilder, key: string, value: unknown): void {
  if (value instanceof RawQuery) {
    throw new InvalidOperation(`tenancy-orm: ${verbOf(query)} on ${String(query.Table)} sets ${key} to raw SQL, so the tenant of the row it names cannot be shown; set it to a value`);
  }
}

/** The tenants of the rows an update in the all-tenants scope changes, read with its own conditions. */
async function tenantsOfUpdatedRows(query: UpdateQueryBuilder<unknown>, model: Class<unknown>, entry: TenantModelEntry): Promise<string[]> {
  const { query: rows } = createQuery(model, SelectQueryBuilder, true, query.Driver);
  if (query.Database) rows.database(query.Database);
  rows.Context.tenancy = { across: READ_REASON };
  rows.Statements.splice(0, rows.Statements.length, ...query.Statements.map((statement) => statement.clone(rows)));
  rows.columns([entry.column]);
  const found = await rows.asRaw<Record<string, unknown>[]>();
  return [...new Set(found.map((row) => String(row[entry.column])))];
}

async function writtenValues(query: QueryBuilder, key: string, model: Class<unknown>, entry: TenantModelEntry, scope: TenantScope): Promise<Written[]> {
  if (query instanceof InsertQueryBuilder) {
    const values = query.getColumnValues(key);
    const tenants = scope.kind === 'tenant' ? values.map(() => scope.tenant.id) : query.getColumnValues(entry.column).map(String);
    values.forEach((value) => refuseRawValue(query, key, value));
    return values.flatMap((value, row) => (value === null || value === undefined ? [] : [{ tenant: tenants[row], value }]));
  }
  if (query instanceof UpdateQueryBuilder && query.Increments.has(key)) {
    throw new InvalidOperation(`tenancy-orm: ${verbOf(query)} on ${String(query.Table)} increments ${key}, so the row it names cannot be shown; set it to a value`);
  }
  if (!(query instanceof UpdateQueryBuilder) || !Object.hasOwn(query.Value, key)) return [];
  const value: unknown = Reflect.get(query.Value, key);
  refuseRawValue(query, key, value);
  if (value === null || value === undefined) return [];
  const tenants = scope.kind === 'tenant' ? [scope.tenant.id] : await tenantsOfUpdatedRows(query, model, entry);
  return tenants.map((tenant) => ({ tenant, value }));
}

/**
 * Inside a tenant the read is confined like any other, so a key of another tenant and a key that names no row read the
 * same: the refusal does not tell whether another tenant has the row.
 */
async function rowsNamed(query: QueryBuilder, model: Class<unknown>, entry: TenantModelEntry, key: string, values: unknown[], scope: TenantScope): Promise<Record<string, unknown>[]> {
  const { query: select } = createQuery(model, SelectQueryBuilder, true, query.Driver);
  if (query.Database) select.database(query.Database);
  if (scope.kind === 'all') select.Context.tenancy = { across: READ_REASON };
  select.withDeleted().withArchived();
  select.columns([key, entry.column]).whereIn(key, values);
  return select.asRaw<Record<string, unknown>[]>();
}

/** A foreign key column of `model` and the tenant model row it names. */
interface ForeignKey {
  readonly column: string;
  readonly target: Class<unknown>;
  readonly targetKey: string;
}

/** The keys other models declare on `model` with `@HasMany`: the relation names the child's column. */
function hasManyKeysOn(model: Class<unknown>): ForeignKey[] {
  const keys: ForeignKey[] = [];
  for (const parent of DI.get(Orm)?.Models.map((m): unknown => m.type) ?? []) {
    if (!isConstructor(parent)) continue;
    // a subclass with a table of its own inherits the relation; the key names a row of the class that declares it
    const inherited = extractModelDescriptor(Object.getPrototypeOf(parent))?.Relations;
    for (const [name, relation] of extractModelDescriptor(parent)?.Relations ?? []) {
      if (inherited?.has(name)) continue;
      if (relation.Type === RelationType.Many && targetModelOf(relation) === model) keys.push({ column: relation.ForeignKey, target: parent, targetKey: relation.PrimaryKey });
    }
  }
  return keys;
}

/** The keys `model` declares with `@BelongsTo`, and those a model declares on it with `@HasMany`. */
function foreignKeysOf(model: Class<unknown>): ForeignKey[] {
  const keys: ForeignKey[] = [];
  for (const relation of extractModelDescriptor(model)?.Relations.values() ?? []) {
    const target = relation.Type === RelationType.One ? targetModelOf(relation) : undefined;
    if (target !== undefined) keys.push({ column: relation.ForeignKey, target, targetKey: relation.PrimaryKey });
  }
  return [...keys, ...hasManyKeysOn(model).filter((h) => !keys.some((k) => k.column === h.column && k.target === h.target))];
}

/**
 * An insert or update of a tenant table that sets a foreign key to a tenant model, declared with `@BelongsTo` on the
 * table's model or with `@HasMany` on the other: every value must name a row of the tenant of the row it is written to.
 * Read in the statement's transaction, so a row inserted before it in the same transaction counts. One select per key
 * the statement sets. Takes no lock: a FOREIGN KEY in the schema is what holds the row after the check.
 */
export async function refuseForeignTenantKeys(query: QueryBuilder, target: TenantTarget, scope: TenantScope): Promise<void> {
  if (!(query instanceof InsertQueryBuilder) && !(query instanceof UpdateQueryBuilder)) return;
  const model = target.model;
  if (!isConstructor(model)) return;
  const models = query.Container.resolve(TenantModels);
  for (const key of foreignKeysOf(model)) {
    const targetEntry = models.of(key.target);
    // a placed parent lives in the tenant's own schema: a key can only name a row of the tenant the statement runs in
    if (targetEntry === undefined || targetEntry.isolation === 'schema') continue;
    const written = await writtenValues(query, key.column, model, target.entry, scope);
    if (written.length === 0) continue;
    const found = await rowsNamed(query, key.target, targetEntry, key.targetKey, [...new Set(written.map((w) => w.value))], scope);
    const named = new Set(found.map((row) => JSON.stringify([String(row[key.targetKey]), String(row[targetEntry.column])])));
    const missing = written.find((w) => !named.has(JSON.stringify([String(w.value), w.tenant])));
    if (missing !== undefined) {
      throw new TenantMismatch(`tenancy-orm: ${verbOf(query)} on ${String(query.Table)} sets ${key.column} ${JSON.stringify(missing.value)}, which names no row of ${targetEntry.table} in tenant "${missing.tenant}"`);
    }
  }
}
