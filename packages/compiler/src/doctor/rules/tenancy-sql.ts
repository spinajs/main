import type { Diagnostic } from '@spinajs/manifest';
import { GENERIC_SQL_DIALECT, isSqlStatement, parseSql } from '../../sql/index.js';
import { nameKey } from '../../sql/resolve.js';
import { unconfinedTables } from '../../sql/tenant-predicates.js';
import { diagnostic, type DoctorRule } from '../rule.js';
import { dialectFor } from './sql-queries.js';
import { isOwn, rowColumn, tenantModels, withoutTenancyIgnored } from './tenancy-models.js';

// The SQL rules analyse DML only (`isSqlStatement`); a TRUNCATE empties a tenant table for every tenant, so TEN002 reads it too.
const TRUNCATE = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*truncate\b/i;

export const tenancyRawSql: DoctorRule = {
  code: 'TEN002',
  describe: 'An sql template of the app that reads or writes a row-mode tenant table has a predicate on its tenant column',
  run(manifest, ctx) {
    const columns = new Map<string, string>();
    for (const facts of tenantModels(manifest, ctx)) {
      const column = rowColumn(facts);
      if (column !== undefined && !columns.has(nameKey(facts.model.tableName))) columns.set(nameKey(facts.model.tableName), column);
    }
    if (columns.size === 0) return [];
    const out: Diagnostic[] = [];
    for (const query of manifest.sqlQueries ?? []) {
      if (query.dynamic || !isOwn(manifest, ctx, query.source) || !(isSqlStatement(query.text) || TRUNCATE.test(query.text))) continue;
      const parsed = parseSql(query.text, dialectFor(query.connection ?? 'default', manifest, ctx) ?? GENERIC_SQL_DIALECT);
      if (!parsed.ok) continue;
      for (const { table, column } of unconfinedTables(parsed.statements, columns)) {
        out.push(diagnostic('TEN002', 'warning', `Raw SQL on tenant table ${table} has no predicate on its tenant column ${column}: it reads or writes the rows of every tenant. Add ${column} = ? with the current tenant`, query.source));
      }
    }
    return withoutTenancyIgnored(manifest, out);
  },
};
