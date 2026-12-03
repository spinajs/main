import { NotSupported } from '@spinajs/exceptions';
import { IdentifierQuoter, RawQuery, sqlDialectOf } from '@spinajs/orm';
import type { InsertQueryBuilder, SqlDialectProfile } from '@spinajs/orm';
import { TenantMismatch } from '@spinajs/tenancy';

import type { TenantModelEntry } from './registry.js';

const insertInto = (entry: TenantModelEntry): string => `tenancy-orm: insert into ${entry.table}`;

const isClass = (value: unknown): value is abstract new (...args: never[]) => unknown => typeof value === 'function';

function grammarOf(query: InsertQueryBuilder): SqlDialectProfile['grammar'] | undefined {
  const driver: unknown = query.Driver.constructor;
  return isClass(driver) ? sqlDialectOf(driver)?.grammar : undefined;
}

/**
 * The update half of an upsert as it applies only to a conflicting row of the written row's tenant: a row of another
 * tenant keeps every column. Undefined where the dialect gives no per-column access to the written row.
 */
function guardedUpdate(query: InsertQueryBuilder, columns: readonly string[], entry: TenantModelEntry): RawQuery[] | undefined {
  const q = (name: string): string => query.Container.resolve(IdentifierQuoter).quote(name);
  const table = q(query.TableAlias ?? query.Table);
  const tenant = q(entry.column);
  const grammar = grammarOf(query);
  if (grammar === 'Sqlite' || grammar === 'PostgresQL') {
    return columns.map((c) => RawQuery.create(`${q(c)} = CASE WHEN ${table}.${tenant} = excluded.${tenant} THEN excluded.${q(c)} ELSE ${table}.${q(c)} END`));
  }
  if (grammar === 'MySQL') {
    // MySQL assigns left to right, so the tenant column itself is never assigned: each IF reads the stored tenant.
    return columns.map((c) => RawQuery.create(`${q(c)} = IF(${tenant} = VALUES(${tenant}), VALUES(${q(c)}), ${q(c)})`));
  }
  return undefined;
}

/**
 * Across tenants an upsert must not move or overwrite a row of another tenant: a conflicting row that belongs to another
 * tenant than the written row is refused before the write, and the update half is rewritten to leave such a row as it
 * is (a row of another tenant written between the read and the statement). A replace deletes the conflicting row and
 * cannot be confined.
 */
export function keepUpsertInItsTenant(query: InsertQueryBuilder, entry: TenantModelEntry): Promise<void> | undefined {
  const what = insertInto(entry);
  if (query.Replace) {
    throw new NotSupported(`${what} with orReplace() across tenants could replace a row of another tenant; update the row inside its tenant, or delete it and insert`);
  }
  const duplicate = query.DuplicateQueryBuilder;
  const updates: Array<string | RawQuery> = duplicate.getColumnsToUpdate() ?? [];
  if (updates.length === 0) return undefined;
  const columns = updates.filter((c): c is string => typeof c === 'string');
  if (columns.length !== updates.length) {
    throw new NotSupported(`${what} with onDuplicate() across tenants updates a raw expression, which cannot be kept to the written row's tenant; name the columns`);
  }
  const guarded = guardedUpdate(query, columns.filter((c) => c !== entry.column), entry);
  if (guarded === undefined) {
    throw new NotSupported(`${what} with onDuplicate() across tenants could change a row of another tenant, and this database's upsert cannot be kept to the written row's tenant; update the row inside its tenant`);
  }
  duplicate.update(guarded);
  return refuseOtherTenantsConflict(query, duplicate.getColumn(), entry);
}

/** One read of the rows the conflict target names; with no target (MySQL conflicts on any unique key) nothing is read. */
async function refuseOtherTenantsConflict(query: InsertQueryBuilder, target: readonly string[], entry: TenantModelEntry): Promise<void> {
  const count = query.Values.length;
  const keys = target.map((c) => query.getColumnValues(c));
  // A target column the rows do not write cannot conflict with them.
  if (count === 0 || keys.length === 0 || keys.some((k) => k.length !== count)) return;
  const keyOf = (values: readonly unknown[]): string => JSON.stringify(values.map((v) => String(v)));
  const tenants = query.getColumnValues(entry.column);
  const written = new Map(Array.from({ length: count }, (_, row) => [keyOf(keys.map((k) => k[row])), String(tenants[row])]));

  const select = query.Driver.select().from(query.Table).columns([...target, entry.column]);
  if (query.Database) select.database(query.Database);
  select.where(function () {
    for (let row = 0; row < count; row += 1) {
      this.orWhere(function () {
        target.forEach((column, i) => this.where(column, keys[i][row]));
      });
    }
  });
  const rows: unknown = await select;
  for (const found of Array.isArray(rows) ? rows.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null) : []) {
    const tenant = written.get(keyOf(target.map((c) => found[c])));
    if (tenant !== undefined && tenant !== String(found[entry.column])) {
      throw new TenantMismatch(
        `${insertInto(entry)} with onDuplicate() conflicts on ${target.join(', ')} ${target.map((c) => JSON.stringify(found[c])).join(', ')} with a row of tenant ${JSON.stringify(String(found[entry.column]))}, written for tenant ${JSON.stringify(tenant)}; an upsert never changes a row of another tenant`,
      );
    }
  }
}
