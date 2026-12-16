import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { ModelBase, SelectQueryBuilder, createQuery, extractModelDescriptor } from '@spinajs/orm';
import { TenantDataPart, TenantExportStore, currentTenant } from '@spinajs/tenancy';
import type { TenantExportTarget, TenantExportWriter, TenantRecord } from '@spinajs/tenancy';

import { TenantModels } from '../tenant-models.js';
import type { ExportReport, ExportedModel, ExportedPart } from './contracts.js';
import { iso } from './record.js';
import type { TenantDataModel, TenantDataPlan } from './walker.js';

export const EXPORT_FORMAT = 'spinajs-tenant-export/1';

const PAGE = 500;

/** Every registered data part, by `order`. */
export async function tenantDataParts(): Promise<TenantDataPart[]> {
  if (!DI.RootContainer.hasRegistered(TenantDataPart)) return [];
  const resolved: unknown = await DI.resolve(Array.ofType(TenantDataPart));
  const parts = Array.isArray(resolved) ? resolved.filter((p): p is TenantDataPart => p instanceof TenantDataPart) : [];
  return parts.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

export function exportTargetOf(target: unknown): TenantExportTarget {
  const fs: unknown = target !== null && typeof target === 'object' && 'fs' in target ? target.fs : undefined;
  const path: unknown = target !== null && typeof target === 'object' && 'path' in target ? target.path : undefined;
  if (typeof fs !== 'string' || fs.trim() === '') throw new InvalidArgument('tenancy-orm: an export names a file provider', 'fs');
  // One spelling per folder: `keepExport` compares the recorded path with the names a provider lists, so './final',
  // 'final/' or 'a//b' would not match and the kept export would be purged.
  const segments = typeof path === 'string' ? path.split('/') : [];
  if (typeof path !== 'string' || path.includes('\\') || segments.some((s) => s.trim() === '' || s === '.' || s === '..')) {
    throw new InvalidArgument('tenancy-orm: an export path is relative and stays inside its provider', 'path');
  }
  return { fs, path };
}

async function exportStore(): Promise<TenantExportStore> {
  if (!DI.RootContainer.hasRegistered(TenantExportStore)) {
    throw new InvalidOperation("tenancy-orm: an export needs a TenantExportStore; import '@spinajs/tenancy/fs' for FsTenantExportStore, which writes to a file provider, or register your own");
  }
  return DI.resolve(TenantExportStore);
}

/**
 * Every row of `model` in the current tenant scope, by primary key, `PAGE` at a time. Soft-deleted and archived rows
 * too: `createQuery` leaves them out by default, and a deletion removes them.
 */
export async function pageTenantRows(model: TenantDataModel, visit: (rows: readonly ModelBase[]) => Promise<void>): Promise<number> {
  const keys = extractModelDescriptor(model.model)?.PrimaryKey ?? [];
  if (keys.length === 0) throw new InvalidOperation(`tenancy-orm: ${model.name} has no primary key, so its rows cannot be paged`);
  const filter = tenantFilterOf(model);
  let rows = 0;
  let after: unknown;
  // spinajs-orm-ignore ORM102: deliberate paging, one query per PAGE rows
  for (;;) {
    const page: unknown = await pageQuery(model, keys, filter, after, rows);
    const items = Array.isArray(page) ? page.filter((row): row is ModelBase => row instanceof ModelBase) : [];
    if (items.length > 0) await visit(items);
    rows += items.length;
    if (items.length < PAGE) return rows;
    after = items[items.length - 1].PrimaryKeyValue;
  }
}

/** A row-mode select names the tenant itself, as the deletion does: the authz part forgets the grants of every key this answers. */
function tenantFilterOf(model: TenantDataModel): { column: string; tenant: string } | undefined {
  if (model.isolation !== 'row') return undefined;
  const column = DI.resolve(TenantModels).of(model.model)?.column ?? '';
  const tenant = currentTenant()?.id;
  if (tenant === undefined || column === '') {
    throw new InvalidOperation(`tenancy-orm: the rows of ${model.name} are not read: the statement cannot be confined to one tenant`);
  }
  return { column, tenant };
}

function pageQuery(model: TenantDataModel, keys: readonly string[], filter: { column: string; tenant: string } | undefined, after: unknown, skipped: number): SelectQueryBuilder {
  const { query } = createQuery(model.model, SelectQueryBuilder);
  query.withDeleted().withArchived();
  if (filter !== undefined) query.where(filter.column, filter.tenant);
  for (const key of keys) query.orderBy(key);
  // One key: from the last one seen; a composite key: by offset.
  if (keys.length === 1 && after !== undefined) query.where(keys[0], '>', after);
  if (keys.length > 1) query.skip(skipped);
  return query.take(PAGE);
}

/** The rows of `model` in the current tenant scope as JSON Lines. */
async function exportModel(model: TenantDataModel, writer: TenantExportWriter): Promise<ExportedModel> {
  const file = `models/${model.name}.jsonl`;
  await writer.append(file, []);
  const rows = await pageTenantRows(model, (items) => writer.append(file, items.map((row) => JSON.stringify(row.dehydrate()))));
  return { model: model.name, file, rows };
}

/** Runs inside the tenant's scope, so a tenant file provider (`fsTenant`) puts the export under the tenant's prefix. */
export async function exportTenantData(plan: TenantDataPlan, record: TenantRecord, target: TenantExportTarget, now: () => number, beat: () => Promise<void>): Promise<ExportReport> {
  const writer = await (await exportStore()).open(target);
  const models: ExportedModel[] = [];
  for (const model of plan.models) {
    models.push(await exportModel(model, writer));
    await beat();
  }
  const parts: ExportedPart[] = [];
  for (const part of await tenantDataParts()) {
    parts.push({ part: part.name, items: await part.export({ tenant: record, keep: [] }, target, writer) });
    await beat();
  }
  const at = iso(now());
  await writer.write('manifest.json', JSON.stringify({ format: EXPORT_FORMAT, at, tenant: record, models, parts }, null, 2));
  return { tenant: record.id, target: { fs: target.fs, path: target.path }, models, parts, at };
}
