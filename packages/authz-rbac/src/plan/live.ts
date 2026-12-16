import type { PlanRow } from '@spinajs/authz-orm/plan';
import type { ISelectQueryBuilder } from '@spinajs/orm';

import { readableExpiry } from '../stores/queries.js';

/** Not expired, by the database's clock. An unreadable expiry ends a grant and keeps a deny in force (fail closed both ways). */
export function live(q: ISelectQueryBuilder<unknown>, alias: string, row: PlanRow, deny: boolean): void {
  const now = row.now();
  const check = readableExpiry(q, `${alias}.expires_at`);
  q.where(function () {
    if (check === undefined || deny) {
      this.whereNull('expires_at').orWhere('expires_at', '>', now);
      if (check !== undefined)
        this.orWhere(function () {
          this.whereNotNull('expires_at').whereNot(function () {
            this.where(check);
          });
        });
      return;
    }
    this.whereNull('expires_at').orWhere(function () {
      this.where('expires_at', '>', now).where(check);
    });
  });
}
