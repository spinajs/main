import { NotSupported } from '@spinajs/exceptions';
import type { InsertQueryBuilder, RawQuery, SelectQueryBuilder } from '@spinajs/orm';
import { TenantMismatch } from '@spinajs/tenancy';

import type { TenantModelEntry } from './tenant-models.js';

const insertInto = (entry: TenantModelEntry): string => `tenancy-orm: insert into ${entry.table}`;

/**
 * Across tenants an upsert must not move or overwrite a row of another tenant: a conflicting row that belongs to another
 * tenant than the written row is refused before the write, and the update half is guarded by the tenant column, so a row
 * of another tenant written between the read and the statement keeps every column. A replace deletes the conflicting row
 * and cannot be confined.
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
  if (query.Driver.supportedFeatures().upsertGuard !== true) {
    throw new NotSupported(`${what} with onDuplicate() across tenants could change a row of another tenant, and this driver's upsert cannot be kept to the written row's tenant; update the row inside its tenant`);
  }
  duplicate.update(columns.filter((c) => c !== entry.column)).whenSame(entry.column);
  return refuseOtherTenantsConflict(query, duplicate.getColumn(), entry);
}

// Rows of a composite target per read: one OR group per row, and SQLite refuses an expression deeper than 1000.
const COMPOSITE_ROWS_PER_READ = 400;

/**
 * Reads the rows the conflict target names, in as many statements as the driver's binding limit and SQLite's expression
 * depth need; with no target (MySQL conflicts on any unique key) nothing is read.
 */
async function refuseOtherTenantsConflict(query: InsertQueryBuilder, target: readonly string[], entry: TenantModelEntry): Promise<void> {
  const count = query.Values.length;
  const keys = target.map((c) => query.getColumnValues(c));
  // A target column the rows do not write cannot conflict with them.
  if (count === 0 || keys.length === 0 || keys.some((k) => k.length !== count)) return;
  const keyOf = (values: readonly unknown[]): string => JSON.stringify(values.map((v) => String(v)));
  const tenants = query.getColumnValues(entry.column);
  const written = new Map(Array.from({ length: count }, (_, row) => [keyOf(keys.map((k) => k[row])), String(tenants[row])]));

  const maxBindings = Number.isFinite(query.Driver.MaxBindings) ? Math.max(1, query.Driver.MaxBindings) : Number.POSITIVE_INFINITY;
  const read = async (narrow: (select: SelectQueryBuilder) => void): Promise<Array<Record<string, unknown>>> => {
    const select = query.Driver.select().from(query.Table).columns([...target, entry.column]);
    if (query.Database) select.database(query.Database);
    narrow(select);
    const rows: unknown = await select;
    return Array.isArray(rows) ? rows.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null) : [];
  };
  const found: Array<Record<string, unknown>> = [];
  if (target.length === 1) {
    const values = [...new Set(keys[0])];
    const size = Math.min(values.length, maxBindings);
    for (let start = 0; start < values.length; start += size) {
      found.push(
        ...(await read((select) => {
          select.whereIn(target[0], values.slice(start, start + size));
        })),
      );
    }
  } else {
    const size = Math.max(1, Math.min(COMPOSITE_ROWS_PER_READ, Math.floor(maxBindings / target.length)));
    for (let start = 0; start < count; start += size) {
      const rows = Array.from({ length: Math.min(count, start + size) - start }, (_, i) => start + i);
      found.push(
        ...(await read((select) => {
          select.where(function () {
            for (const row of rows) {
              this.orWhere(function () {
                for (let i = 0; i < target.length; i += 1) this.where(target[i], keys[i][row]);
              });
            }
          });
        })),
      );
    }
  }

  // A found row whose key matches no written key by text is one the database takes as equal (a collation that ignores
  // letter case or trailing spaces): it can only be the written row's tenant when the statement writes one tenant.
  const only = new Set(written.values());
  for (const row of found) {
    const tenant = written.get(keyOf(target.map((c) => row[c]))) ?? (only.size === 1 ? [...only][0] : undefined);
    if (tenant === undefined || tenant !== String(row[entry.column])) {
      throw new TenantMismatch(
        `${insertInto(entry)} with onDuplicate() conflicts on ${target.join(', ')} ${target.map((c) => JSON.stringify(row[c])).join(', ')} with a row of tenant ${JSON.stringify(String(row[entry.column]))}, written for ${tenant === undefined ? 'a key it does not write by that text' : `tenant ${JSON.stringify(tenant)}`}; an upsert never changes a row of another tenant`,
      );
    }
  }
}
