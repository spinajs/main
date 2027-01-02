import { Wrapper } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import type { RlsRow } from '../plan/index.js';
import { RLS_SETTINGS } from './sql.js';
import type { RlsTable } from './sql.js';

/** The policy row of `t` on `driver`'s dialect. */
export function rlsRow(driver: OrmDriver, t: RlsTable): RlsRow {
  return Object.freeze({
    type: t.type,
    id: Wrapper.Text(t.idColumn),
    relation: (name: string) => {
      const r = t.relations(name);
      return r === undefined ? undefined : Object.freeze({ column: r.column, ...(r.typeColumn !== undefined ? { typeColumn: r.typeColumn } : {}) });
    },
    ancestorTable: t.ancestorTable,
    parents: t.parents,
    now: () => driver.clock().now(),
    from: (table: string, alias: string) => driver.select<unknown>().from(table, alias),
    idIn: (where, column, ids) => {
      where.whereIn(Wrapper.Text(column), [...new Set(ids)]);
    },
    subjectKeyIn: (where, column, deny) => {
      if (deny === true) where.whereInSessionList(column, RLS_SETTINGS.denySubjectKeys, RLS_SETTINGS.subjectKeys);
      else where.whereInSessionList(column, RLS_SETTINGS.subjectKeys);
    },
    principalIn: (where, { column, typeColumn }) => {
      if (typeColumn === undefined) where.whereInSessionRecords({ id: Wrapper.Text(column) }, RLS_SETTINGS.principal, { type: 'user' });
      else where.whereInSessionRecords({ type: Wrapper.Text(typeColumn), id: Wrapper.Text(column) }, RLS_SETTINGS.principal);
    },
  } satisfies RlsRow);
}
