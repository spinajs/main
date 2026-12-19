import { NewInstance } from '@spinajs/di';
import type { IntervalUnit } from '@spinajs/orm';
import { SqlClockQueryBuilder } from '@spinajs/orm-sql';

/** The start of the current transaction, as for a column default. */
export const POSTGRES_NOW_SQL = 'CURRENT_TIMESTAMP';

const MAKE_INTERVAL_ARGUMENTS: Record<IntervalUnit, string> = { second: 'secs', minute: 'mins', hour: 'hours', day: 'days' };

@NewInstance()
export class PostgresClockQueryBuilder extends SqlClockQueryBuilder {
  protected nowSql(): string {
    return POSTGRES_NOW_SQL;
  }

  protected agoSql(amount: number, unit: IntervalUnit): string {
    return `(CURRENT_TIMESTAMP - make_interval(${MAKE_INTERVAL_ARGUMENTS[unit]} => ${amount}))`;
  }

  // clock_timestamp(), not now(): now() is frozen at the start of the transaction
  protected epochMillisSql(): string {
    return 'CAST(ROUND(EXTRACT(EPOCH FROM clock_timestamp()) * 1000) AS BIGINT)';
  }
}
