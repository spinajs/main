import type { PlanRow } from '@spinajs/authz-orm/plan';
import type { ISelectQueryBuilder } from '@spinajs/orm';

/** Not expired, by the database's clock. An unreadable expiry ends a grant and keeps a deny in force (fail closed both ways). */
export function live(q: ISelectQueryBuilder<unknown>, row: PlanRow, deny: boolean): void {
  const now = row.now();
  q.where(function () {
    if (deny) {
      this.whereNull('expires_at')
        .orWhere('expires_at', '>', now)
        .orWhere(function () {
          this.whereNotNull('expires_at').whereNot(function () {
            this.whereReadableDatetime('expires_at');
          });
        });
      return;
    }
    this.whereNull('expires_at').orWhere(function () {
      this.where('expires_at', '>', now).whereReadableDatetime('expires_at');
    });
  });
}
