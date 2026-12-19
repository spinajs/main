import { NewInstance } from '@spinajs/di';
import { ClockQueryCompiler } from '@spinajs/orm';
import type { ICompilerOutput, IntervalUnit } from '@spinajs/orm';

/** The text the datetime converter writes, so stored values compare with it as text. */
export const SQLITE_NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

@NewInstance()
export class SqliteClockQueryCompiler extends ClockQueryCompiler {
  public now(): ICompilerOutput {
    return this.output(SQLITE_NOW_SQL);
  }

  // the text format of now(), so the columns compare as text
  public ago(amount: number, unit: IntervalUnit): ICompilerOutput {
    return this.output(`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${amount} ${unit}s'))`);
  }

  public epochMillis(): ICompilerOutput {
    return this.output("SELECT CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER) AS ms");
  }
}
