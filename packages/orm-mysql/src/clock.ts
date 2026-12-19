import { NewInstance } from '@spinajs/di';
import { ClockQueryCompiler } from '@spinajs/orm';
import type { ICompilerOutput, IntervalUnit } from '@spinajs/orm';

/**
 * The clock of a `TimeZone: 'UTC'` connection. A column default cannot call UTC_TIMESTAMP, so `default().dateTime()`
 * stays CURRENT_TIMESTAMP(3), which is the same instant in the UTC session the driver opens.
 */
@NewInstance()
export class MySqlClockQueryCompiler extends ClockQueryCompiler {
  public now(): ICompilerOutput {
    return this.output(this.nowSql());
  }

  public ago(amount: number, unit: IntervalUnit): ICompilerOutput {
    return this.output(`(${this.nowSql()} - INTERVAL ${amount} ${unit.toUpperCase()})`);
  }

  // UTC_TIMESTAMP, not UNIX_TIMESTAMP(NOW()): mapping a session-local time back to epoch is off by an hour inside a repeated DST hour
  public epochMillis(): ICompilerOutput {
    return this.output("SELECT TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', UTC_TIMESTAMP(3)) DIV 1000 AS ms");
  }

  protected nowSql(): string {
    return 'UTC_TIMESTAMP(3)';
  }
}

/** The clock of a connection not pinned to UTC: the session wall clock, the clock datetimes are written in. */
@NewInstance()
export class MySqlSessionClockQueryCompiler extends MySqlClockQueryCompiler {
  protected nowSql(): string {
    return 'NOW(3)';
  }
}
