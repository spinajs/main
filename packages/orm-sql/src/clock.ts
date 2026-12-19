import { NewInstance } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { ClockQueryBuilder, QueryContext } from '@spinajs/orm';

import type { SqlDriver } from './index.js';

@NewInstance()
export class SqlClockQueryBuilder<D extends SqlDriver = SqlDriver> extends ClockQueryBuilder<D> {
  /** A bare SELECT, not the select builder, which always emits a FROM; `executeOnDb` joins the transaction in scope. */
  public async epochMillis(): Promise<number> {
    const stmt = `SELECT ${this.epochMillisSql()} AS ms`;
    this.driver.Log?.trace({ sql: stmt, bindings: [], context: String(QueryContext.Select) }, '%s', stmt);
    const [row]: Array<{ ms: number | string }> = await this.driver.executeOnDb(stmt, [], QueryContext.Select);
    // Postgres and MSSQL return a BIGINT as text.
    return Number(row.ms);
  }

  protected epochMillisSql(): string {
    throw new NotSupported(`driver ${this.driver.Options.Driver} cannot read the database time`);
  }
}
