import { NewInstance } from '@spinajs/di';
import { ClockQueryCompiler } from '@spinajs/orm';
import type { ICompilerOutput, IntervalUnit } from '@spinajs/orm';

export const MSSQL_NOW_SQL = 'SYSDATETIMEOFFSET()';

@NewInstance()
export class MsSqlClockQueryCompiler extends ClockQueryCompiler {
  public now(): ICompilerOutput {
    return this.output(MSSQL_NOW_SQL);
  }

  public ago(amount: number, unit: IntervalUnit): ICompilerOutput {
    return this.output(`(DATEADD(${unit}, -${amount}, ${MSSQL_NOW_SQL}))`);
  }

  public epochMillis(): ICompilerOutput {
    return this.output("SELECT DATEDIFF_BIG(MILLISECOND, '19700101', SYSUTCDATETIME()) AS ms");
  }
}
