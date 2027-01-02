import { AuthzAdminFailure, GLOBAL } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { InvalidCursor, SortOrder } from '@spinajs/orm';
import type { IKeysetPageOptions, ISelectQueryBuilder, IWhereBuilder } from '@spinajs/orm';

import type { Page } from '../admin/ports.js';
import { cursorWithOffset, invalidCursor } from './cursor.js';
import { withExpirySet } from './records.js';

/** Live at `at`: no expiry, one strictly after `at`, or one the converter cannot read, which the model refuses rather than the filter dropping it. */
export function whereLive(query: IWhereBuilder<unknown>, at: Date): void {
  query.where(function () {
    this.whereNull('expires_at')
      .orWhere('expires_at', '>', at)
      .orWhere(function () {
        this.whereNotNull('expires_at').whereNot(function () {
          this.whereReadableDatetime('expires_at');
        });
      });
  });
}

/**
 * The matches of `query` in `orderBy` order. Without a page, every match in one query. With one, at most `max` rows
 * and the `total` of the unpaged result; a negative or fractional `limit` or `offset`, a cursor this list did not
 * issue, and a cursor together with an `offset` are `invalid_page`. `next`, the `after` of the following page, is set
 * when more rows follow a page without an `offset`.
 */
export async function readList<R>(query: () => ISelectQueryBuilder<R[]>, orderBy: IKeysetPageOptions<R>['orderBy'], page: Page | undefined, max: number, where: string): Promise<{ rows: readonly R[]; total: number; next?: string }> {
  const ordered = () => {
    const select = withExpirySet(query());
    for (const [column, direction] of orderBy) select.order(column, direction === 'asc' ? SortOrder.ASC : SortOrder.DESC);
    return select;
  };

  if (!page) {
    const rows = await ordered();
    return { rows, total: rows.length };
  }

  for (const name of ['limit', 'offset'] as const) {
    const value = page[name];
    if (!Number.isInteger(value) || value < 0) throw new AuthzAdminFailure('invalid_page', `${where}: page.${name} must be a non-negative integer, got ${String(value)}`, 'page');
  }
  const { offset, after } = page;
  if (after !== undefined && offset > 0) throw cursorWithOffset(where);

  const limit = Math.min(page.limit, max);
  const total = await query().selectCount();
  if (limit === 0) return { rows: [], total };
  if (offset > 0) return { rows: await ordered().skip(offset).take(limit), total };

  try {
    const { items, next } = await withExpirySet(query()).paginate({ orderBy, limit, ...(after === undefined ? {} : { after }) });
    return { rows: items, total, ...(next === null ? {} : { next }) };
  } catch (err) {
    if (err instanceof InvalidCursor) throw invalidCursor(where);
    throw err;
  }
}

/** Refuses GLOBAL and type-level refs (`wrong_scope_type`); `rule` says why a scope node is needed. */
export function requireScopeNode(scope: ResourceRef, where: string, rule: string): void {
  if (scope?.type === GLOBAL.type || !scope?.id) {
    throw new AuthzAdminFailure('wrong_scope_type', `${where}: ${rule}, not ${scope?.type === GLOBAL.type ? 'GLOBAL' : `the type-level ref ${scope?.type}`}`, 'scope');
  }
}
