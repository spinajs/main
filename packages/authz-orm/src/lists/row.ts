import { Wrapper } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { AncestorRecord } from '../ancestors/record.js';
import { AUTHZ_RESOURCE_ANCESTOR_TABLE } from '../ancestors/table.js';
import type { PlanRow } from '../plan/index.js';
import { recordDriver } from '../records.js';
import { namedRelation } from '../registry.js';
import type { ResourceEntry } from '../registry.js';

/**
 * The database of the ancestor table when `driver` is another connection of the server `AncestorRecord`'s connection
 * is on (`SharedServer`): unqualified, the table would be read in `driver`'s own database, which AncestorRecord never writes.
 */
function ancestorDatabase(driver: OrmDriver): string | undefined {
  const server = driver.Options.SharedServer;
  if (server === undefined || server === '') return undefined;
  const own = recordDriver(AncestorRecord);
  return own !== driver && own.Options.SharedServer === server ? own.Options.Database : undefined;
}

/** The row of `query` as plan terms see it; their sub-queries run on the query's connection. */
export function planRow(query: { readonly Driver: OrmDriver }, entry: ResourceEntry): PlanRow {
  const driver = query.Driver;
  const relation = (name: string): { column: string; typeColumn?: string } | undefined => {
    const columns: { column: string; typeColumn?: string } | undefined = name === 'owner' ? entry.owner : name === 'self' ? entry.self : namedRelation(entry, name);
    if (!columns) return undefined;
    return Object.freeze({ column: columns.column, ...(columns.typeColumn !== undefined ? { typeColumn: columns.typeColumn } : {}) });
  };
  const database = ancestorDatabase(driver);
  return Object.freeze({
    type: entry.type,
    id: Wrapper.Text(entry.idColumn),
    relation,
    ancestorTable: AUTHZ_RESOURCE_ANCESTOR_TABLE,
    now: () => driver.now(),
    from: (table: string, alias: string) => {
      const select = driver.select<unknown>().from(table, alias);
      if (table === AUTHZ_RESOURCE_ANCESTOR_TABLE && database !== undefined) select.database(database);
      return select;
    },
  });
}
