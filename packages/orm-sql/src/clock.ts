import { NewInstance } from '@spinajs/di';
import { ClockQueryBuilder, QueryContext } from '@spinajs/orm';

import type { SqlDriver } from './index.js';

@NewInstance()
export class SqlClockQueryBuilder<D extends SqlDriver = SqlDriver> extends ClockQueryBuilder<D> {
  /** Straight to `executeOnDb`, which joins the transaction in scope: the statement has no FROM, which the select builder always emits. */
  public async epochMillis(): Promise<number> {
    const { expression, bindings } = this.compiler().epochMillis();
    const stmt = expression ?? '';
    const params = bindings ?? [];
    this.driver.Log?.trace({ sql: stmt, bindings: params, context: String(QueryContext.Select) }, '%s', stmt);
    const [row]: Array<{ ms: number | string }> = await this.driver.executeOnDb(stmt, params, QueryContext.Select);
    // Postgres and MSSQL return a BIGINT as text.
    return Number(row.ms);
  }
}
