import type { Diagnostic, Manifest, ModelEntry } from '@spinajs/manifest';
import { GENERIC_SQL_DIALECT, isSqlStatement, parseSql } from '../../sql/index.js';
import { writtenTables } from '../../sql/parse.js';
import { diagnostic, type DoctorContext, type DoctorRule } from '../rule.js';
import { dialectFor } from './sql-queries.js';

/** Written in an sql template whose code invalidates the cache itself after the write. */
export const CACHE_INVALIDATED_MARKER = 'spinajs-cache-invalidated';

const tableKey = (connection: string | undefined, table: string): string => `${connection ?? 'default'}:${table.toLowerCase()}`;

/** The tables of the models declared cacheable, by connection and lower-cased name. */
function cachedTables(manifest: Manifest): Map<string, ModelEntry> {
  const declared = new Set((manifest.cacheModels ?? []).map((c) => c.model));
  return new Map(manifest.models.filter((m) => declared.has(m.id)).map((m) => [tableKey(m.connection, m.tableName), m]));
}

const staleMessage = (table: string, model: ModelEntry): string =>
  `This sql template writes table '${table}' of ${model.className}, a model declared cacheable, and the cache does not see raw SQL: cached reads of the table stay stale until their TTL. Call model(${model.className}) of the service CachedModelInvalidator (@spinajs/cache-orm) after the write, then mark the template with the comment -- ${CACHE_INVALIDATED_MARKER}.`;

function rawWrites(manifest: Manifest, ctx: DoctorContext): Diagnostic[] {
  const tables = cachedTables(manifest);
  if (tables.size === 0) return [];
  const out: Diagnostic[] = [];
  for (const query of manifest.sqlQueries ?? []) {
    if (query.dynamic || !isSqlStatement(query.text) || query.text.includes(CACHE_INVALIDATED_MARKER)) continue;
    const connection = query.connection ?? 'default';
    const parsed = parseSql(query.text, dialectFor(connection, manifest, ctx) ?? GENERIC_SQL_DIALECT);
    if (!parsed.ok) continue;
    for (const table of writtenTables(parsed.statements)) {
      const model = tables.get(tableKey(connection, table));
      if (model) out.push(diagnostic('CACHE003', 'warning', staleMessage(table, model), query.source));
    }
  }
  return out;
}

export const rawWriteOnCachedTable: DoctorRule = {
  code: 'CACHE003',
  describe: 'No sql template writes the table of a model declared cacheable, which the cache does not see',
  run: rawWrites,
};
