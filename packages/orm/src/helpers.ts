import type { IColumnDescriptor, InsertBehaviour, IUpdateResult } from './interfaces.js';
import type { ModelBase } from './model.js';
import _ from 'lodash';
import { NoRowsAffected } from './exceptions.js';

/**
 *
 * Insert model into database
 *
 * @param model model or models to insert
 * @param behaviour insert behaviour
 * @returns
 */
export async function insertModel<T extends ModelBase>(model: T | T[], behaviour?: InsertBehaviour): Promise<T | T[]> {
  if (_.isArray(model)) {
    if (model.length === 0) {
      return model;
    }

    const res: IUpdateResult = await (model[0].constructor as typeof ModelBase).insert(model, behaviour);

    // `uuid` and `assigned` primary keys report LastInsertId 0 on a successful insert, so
    // only RowsAffected signals failure. See @Primary({ generated }) in the ORM docs.
    if (res.RowsAffected <= 0) {
      throw new NoRowsAffected();
    }

    return model;
  }

  const res: IUpdateResult = await model.insert(behaviour);
  if (res.RowsAffected <= 0) {
    throw new NoRowsAffected();
  }

  return model;
}

/**
 * The column of `columns` (a `tableInfo()` result) called `name`: the exact name, else the only one equal
 * ignoring case. Unquoted SQL names ignore case, so a configured name may differ in case from the table's
 * spelling; the returned `Name` is the table's own, which also works quoted.
 */
export function findColumn(columns: readonly IColumnDescriptor[] | null | undefined, name: string): IColumnDescriptor | undefined {
  if (!columns) return undefined;

  const exact = columns.find((c) => c.Name === name);
  if (exact) return exact;

  const folded = columns.filter((c) => c.Name.toLowerCase() === name.toLowerCase());
  return folded.length === 1 ? folded[0] : undefined;
}

/** `text` with every line terminator ( also U+2028 and U+2029 ) replaced by a space, so it stays on one line of SQL or source. */
export function toSingleLine(text: string): string {
  return text.replace(/[\r\n\p{Zl}\p{Zp}]/gu, ' ');
}
