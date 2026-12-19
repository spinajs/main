import { NewInstance } from '@spinajs/di';
import { ClockQueryCompiler } from '@spinajs/orm';
import type { ICompilerOutput, IntervalUnit } from '@spinajs/orm';

/** The start of the current transaction, as for a column default. */
export const POSTGRES_NOW_SQL = 'CURRENT_TIMESTAMP';

const MAKE_INTERVAL_ARGUMENTS: Record<IntervalUnit, string> = { second: 'secs', minute: 'mins', hour: 'hours', day: 'days' };

@NewInstance()
export class PostgresClockQueryCompiler extends ClockQueryCompiler {
  public now(): ICompilerOutput {
    return this.output(POSTGRES_NOW_SQL);
  }

  public ago(amount: number, unit: IntervalUnit): ICompilerOutput {
    return this.output(`(CURRENT_TIMESTAMP - make_interval(${MAKE_INTERVAL_ARGUMENTS[unit]} => ${amount}))`);
  }

  // clock_timestamp(), not now(): now() is frozen at the start of the transaction
  public epochMillis(): ICompilerOutput {
    return this.output('SELECT CAST(ROUND(EXTRACT(EPOCH FROM clock_timestamp()) * 1000) AS BIGINT) AS ms');
  }
}
