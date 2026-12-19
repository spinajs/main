import { NewInstance } from '@spinajs/di';
import type { IntervalUnit } from '@spinajs/orm';
import { SqlClockQueryBuilder } from '@spinajs/orm-sql';

/**
 * The clock of a `TimeZone: 'UTC'` connection. A column default cannot call UTC_TIMESTAMP, so `default().dateTime()`
 * stays CURRENT_TIMESTAMP(3), which is the same instant in the UTC session the driver opens.
 */
@NewInstance()
export class MySqlClockQueryBuilder extends SqlClockQueryBuilder {
  protected nowSql(): string {
    return 'UTC_TIMESTAMP(3)';
  }

  protected agoSql(amount: number, unit: IntervalUnit): string {
    return `(${this.nowSql()} - INTERVAL ${amount} ${unit.toUpperCase()})`;
  }

  // UTC_TIMESTAMP, not UNIX_TIMESTAMP(NOW()): mapping a session-local time back to epoch is off by an hour inside a repeated DST hour
  protected epochMillisSql(): string {
    return "TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', UTC_TIMESTAMP(3)) DIV 1000";
  }
}

/** The clock of a connection not pinned to UTC: the session wall clock, the clock datetimes are written in. */
@NewInstance()
export class MySqlSessionClockQueryBuilder extends MySqlClockQueryBuilder {
  protected nowSql(): string {
    return 'NOW(3)';
  }
}
