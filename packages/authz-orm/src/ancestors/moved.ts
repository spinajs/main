import { resourceKey } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { extractModelDescriptor } from '@spinajs/orm';
import type { OrmDriver, RowChange } from '@spinajs/orm';
import { idText } from '@spinajs/util';

import { changeBusOf, ormDomain } from '../host.js';
import type { ResourceEntry } from '../registry.js';
import { SYSTEM_REF } from './cleanup.js';
import { afterCommit } from './commit.js';

/** Past this many moved rows one change carries `*`, as a membership write does past MEMBERSHIP_TAG_LIMIT. */
const MOVE_TAG_LIMIT = 1000;

/** Ids of the rows that existed before the write and hold another `@Parent` value after it, compared as the table stores it. */
export function movedRows(entry: ResourceEntry, rows: readonly RowChange[]): string[] {
  const moved = ({ before, after }: RowChange): boolean => before !== undefined && after !== undefined && entry.parents.some((p) => idText(before[p.column]) !== idText(after[p.column]));
  return rows.filter(moved).map((r) => r.id);
}

/** The `@SoftDelete` and `@Archived` columns of a resource model: a row with either one set is one authz does not find. */
export function visibilityColumns(entry: ResourceEntry): string[] {
  const descriptor = extractModelDescriptor(entry.registered);
  return [descriptor?.SoftDelete?.DeletedAt, descriptor?.Archived?.ArchivedAt].filter((c): c is string => typeof c === 'string' && c !== '');
}

/** Ids of the rows a write hid or showed again: authz stops finding them, or finds them again, from now on. */
export function visibilityChangedRows(entry: ResourceEntry, rows: readonly RowChange[]): string[] {
  const columns = visibilityColumns(entry);
  if (columns.length === 0) return [];
  const hidden = (row: Readonly<Record<string, unknown>>): boolean => columns.some((c) => row[c] !== null && row[c] !== undefined);
  return rows.filter(({ before, after }) => before !== undefined && after !== undefined && hidden(before) !== hidden(after)).map((r) => r.id);
}

/**
 * After the outermost commit, one change on the domain's bus. A cached decision carries the `scope:` tag of its resource
 * and of each ancestor, so `scope:<moved row>` drops the decisions below it, and every type-level read (`scope:*`) with them.
 */
export async function publishMoved(driver: OrmDriver, moved: readonly ResourceRef[] | '*'): Promise<void> {
  if (moved !== '*' && moved.length === 0) return;
  const domain = ormDomain();
  const tags = moved === '*' || moved.length > MOVE_TAG_LIMIT ? ['*'] : [...new Set(moved.map((r) => `scope:${resourceKey(r)}`))];
  await afterCommit(driver, 'publishing the move', async () => {
    const bus = await changeBusOf(domain);
    await bus?.publish(Object.freeze({ domain, tags: Object.freeze(tags), actor: SYSTEM_REF, at: new Date() }));
  });
}
