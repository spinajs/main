import { Wrapper } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { AncestorRecord } from '../ancestors/record.js';
import { AUTHZ_RESOURCE_ANCESTOR_TABLE } from '../ancestors/table.js';
import type { PlanRow } from '../plan/index.js';
import { recordDriver } from '../records.js';
import { namedRelation } from '../registry.js';
import type { ResourceEntry } from '../registry.js';

/** The row of `query` as plan terms see it; their sub-queries run on the query's connection. */
export function planRow(query: { readonly Driver: OrmDriver }, entry: ResourceEntry): PlanRow {
  const driver = query.Driver;
  const relation = (name: string): { column: string; typeColumn?: string } | undefined => {
    const columns: { column: string; typeColumn?: string } | undefined = name === 'owner' ? entry.owner : name === 'self' ? entry.self : namedRelation(entry, name);
    if (!columns) return undefined;
    return Object.freeze({ column: columns.column, ...(columns.typeColumn !== undefined ? { typeColumn: columns.typeColumn } : {}) });
  };
  // Every table a term reads through from() is an authz table, on the authz connection. On another connection of its
  // server it is named in the authz connection's database: unqualified it would be read in the query's own database.
  let resolved = false;
  let authzDatabase: string | undefined;
  const databaseOfAuthz = (): string | undefined => {
    if (!resolved) {
      const authz = driver.Options.SharedServer ? recordDriver(AncestorRecord) : driver;
      authzDatabase = authz !== driver && driver.sharesServerWith(authz) ? authz.Options.Database : undefined;
      resolved = true;
    }
    return authzDatabase;
  };
  return Object.freeze({
    type: entry.type,
    id: Wrapper.Text(entry.idColumn),
    relation,
    ancestorTable: AUTHZ_RESOURCE_ANCESTOR_TABLE,
    now: () => driver.clock().now(),
    from: (table: string, alias: string) => {
      const select = driver.select<unknown>().from(table, alias);
      const database = databaseOfAuthz();
      if (database !== undefined) select.database(database);
      return select;
    },
  });
}
