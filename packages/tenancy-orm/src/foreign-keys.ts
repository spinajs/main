import { isConstructor } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { InsertQueryBuilder, RawQuery, RelationType, SelectQueryBuilder, UpdateQueryBuilder, createQuery, extractModelDescriptor } from '@spinajs/orm';
import type { IRelationDescriptor, QueryBuilder } from '@spinajs/orm';
import { TenantMismatch } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

import { markAcrossTenants } from './marker.js';
import { tenantModelOf } from './registry.js';
import type { TenantModelEntry } from './registry.js';
import type { TenantTarget } from './target.js';
import { verbOf } from './target.js';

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
  markAcrossTenants(rows, READ_REASON);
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
  if (scope.kind === 'all') markAcrossTenants(select, READ_REASON);
  select.withDeleted().withArchived();
  select.columns([key, entry.column]).whereIn(key, values);
  return select.asRaw<Record<string, unknown>[]>();
}

/**
 * An insert or update of a tenant table that sets a `@BelongsTo` foreign key to a tenant model: every value must name a
 * row of the tenant of the row it is written to. Read in the statement's transaction, so a row inserted before it in
 * the same transaction counts. One select per relation whose key the statement sets.
 */
export async function refuseForeignTenantKeys(query: QueryBuilder, target: TenantTarget, scope: TenantScope): Promise<void> {
  if (!(query instanceof InsertQueryBuilder) && !(query instanceof UpdateQueryBuilder)) return;
  const model = target.model;
  if (!isConstructor(model)) return;
  for (const relation of extractModelDescriptor(model)?.Relations.values() ?? []) {
    if (relation.Type !== RelationType.One) continue;
    const targetModel = targetModelOf(relation);
    const targetEntry = targetModel === undefined ? undefined : tenantModelOf(targetModel);
    if (targetModel === undefined || targetEntry === undefined) continue;
    const written = await writtenValues(query, relation.ForeignKey, model, target.entry, scope);
    if (written.length === 0) continue;
    const found = await rowsNamed(query, targetModel, targetEntry, relation.PrimaryKey, [...new Set(written.map((w) => w.value))], scope);
    const missing = written.find((w) => !found.some((row) => String(row[relation.PrimaryKey]) === String(w.value) && String(row[targetEntry.column]) === w.tenant));
    if (missing !== undefined) {
      throw new TenantMismatch(`tenancy-orm: ${verbOf(query)} on ${String(query.Table)} sets ${relation.ForeignKey} ${JSON.stringify(missing.value)}, which names no row of ${targetEntry.table} in tenant "${missing.tenant}"`);
    }
  }
}
