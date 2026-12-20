import { RelationType } from '@spinajs/orm';
import type { IRelationDescriptor } from '@spinajs/orm';
import { runAcrossTenants } from '@spinajs/tenancy';

import type { CheckedModel } from './options.js';
import type { World } from './world.js';

export interface SnapshotRow {
  readonly key: string;
  readonly tenant: string;
  readonly values: Readonly<Record<string, unknown>>;
  /** Every column, sorted by name, as one string: "unchanged" is a string compare. */
  readonly canonical: string;
}

/** Table name to its rows by primary key, read across tenants. */
export type Snapshot = ReadonlyMap<string, ReadonlyMap<string, SnapshotRow>>;

const byKey = (x: SnapshotRow, y: SnapshotRow): number => x.key.localeCompare(y.key, 'en', { numeric: true });

const plain = (value: unknown): unknown => (value instanceof Uint8Array ? Buffer.from(value).toString('hex') : typeof value === 'bigint' ? value.toString() : value);

function canonical(values: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(
    Object.keys(values)
      .sort()
      .map((name) => [name, plain(values[name])]),
  );
}

/** A tenant column value as text; the snapshot and the join check read a tenant the same way. */
export const tenantText = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'bigint' ? value.toString() : value instanceof Uint8Array ? Buffer.from(value).toString() : (JSON.stringify(value) ?? '');

/** Whether two column values are equal as the snapshot compares them. */
export const sameValue = (x: unknown, y: unknown): boolean => JSON.stringify(plain(x)) === JSON.stringify(plain(y));

const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export async function snapshot(models: readonly CheckedModel[]): Promise<Snapshot> {
  const tables = new Map<string, Map<string, SnapshotRow>>();
  for (const m of models) {
    const result: unknown = await runAcrossTenants('tenantIsolation snapshot', async () => await m.driver.select().from(m.table));
    const rows = new Map<string, SnapshotRow>();
    for (const values of Array.isArray(result) ? result.filter(isRow) : []) {
      const key = String(values[m.primaryKey]);
      rows.set(key, { key, tenant: tenantText(values[m.column]), values, canonical: canonical(values) });
    }
    tables.set(m.table, rows);
  }
  return tables;
}

/** The rows of `table` in key order, of `tenant` only when one is given. */
export function rowsOf(snap: Snapshot, table: string, tenant?: string): SnapshotRow[] {
  return [...(snap.get(table)?.values() ?? [])].filter((row) => tenant === undefined || row.tenant === tenant).sort(byKey);
}

export async function reset(models: readonly CheckedModel[]): Promise<void> {
  for (const m of [...models].reverse()) {
    await runAcrossTenants('tenantIsolation reset', async () => await m.driver.del().from(m.table).where(true));
  }
}

/** Adds each table's unique index columns: a column's Unique flag misses an index of several columns. */
export function withUniqueIndexes(models: readonly CheckedModel[]): Promise<CheckedModel[]> {
  return Promise.all(
    models.map(async (m) => {
      const indexes = m.driver.supportedFeatures().tableIndexes === true ? await m.driver.schema().tableIndexes(m.table) : [];
      const columns = indexes.filter((index) => index.unique && !index.primary).flatMap((index) => index.columns);
      return { ...m, unique: new Set([...m.unique, ...columns]) };
    }),
  );
}

/** The isolated model a relation points at, if any. */
export function targetOf(relation: IRelationDescriptor, models: readonly CheckedModel[]): CheckedModel | undefined {
  const target: unknown = relation.TargetModel;
  return models.find((m) => target === m.model || relation.TargetModelType === m.model.name);
}

export function relationsOf(m: CheckedModel): IRelationDescriptor[] {
  return [...m.descriptor.Relations.values()];
}

const belongsTo = (m: CheckedModel, models: readonly CheckedModel[]): IRelationDescriptor[] => relationsOf(m).filter((r) => r.Type === RelationType.One && targetOf(r, models) !== undefined);

/**
 * Writes the cross-tenant foreign keys of `world.links`. `driver.execute()` sends the builder without the query
 * middlewares: a tenant layer refuses such a key, so this is the only way to plant one.
 */
export async function plant(world: World, models: readonly CheckedModel[], snap: Snapshot, tenants: readonly [string, string]): Promise<void> {
  const [a, b] = tenants;
  for (const link of world.links) {
    const m = models[link.model % models.length];
    const relations = belongsTo(m, models);
    if (relations.length === 0) continue;
    const relation = relations[link.relation % relations.length];
    const target = targetOf(relation, models);
    if (target === undefined) continue;
    const [from, to] = link.from === 'a' ? [a, b] : [b, a];
    const rows = rowsOf(snap, m.table, from);
    const targets = rowsOf(snap, target.table, to);
    if (rows.length === 0 || targets.length === 0) continue;
    const row = rows[link.row % rows.length];
    const value = targets[link.target % targets.length].values[relation.PrimaryKey || target.primaryKey];
    await runAcrossTenants('tenantIsolation plant', () => m.driver.execute(m.driver.update().in(m.table).update({ [relation.ForeignKey]: value }).where(m.primaryKey, row.values[m.primaryKey])));
  }
}

/** `table #key` of every row of `tenant` that `after` changed, removed or added. */
export function changedRows(before: Snapshot, after: Snapshot, tenant: string): string[] {
  const changed: string[] = [];
  for (const [table, rows] of before) {
    const now = after.get(table);
    for (const row of rows.values()) {
      if (row.tenant !== tenant) continue;
      const current = now?.get(row.key);
      if (current === undefined || current.canonical !== row.canonical) changed.push(`${table} #${row.key}`);
    }
    for (const row of now?.values() ?? []) {
      if (row.tenant === tenant && rows.get(row.key)?.tenant !== tenant) changed.push(`${table} #${row.key}`);
    }
  }
  return changed;
}
