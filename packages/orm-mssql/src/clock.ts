import { NewInstance } from '@spinajs/di';
import type { IntervalUnit } from '@spinajs/orm';
import { SqlClockQueryBuilder } from '@spinajs/orm-sql';

export const MSSQL_NOW_SQL = 'SYSDATETIMEOFFSET()';

@NewInstance()
export class MsSqlClockQueryBuilder extends SqlClockQueryBuilder {
  protected nowSql(): string {
    return MSSQL_NOW_SQL;
  }

  protected agoSql(amount: number, unit: IntervalUnit): string {
    return `(DATEADD(${unit}, -${amount}, ${MSSQL_NOW_SQL}))`;
  }

  protected epochMillisSql(): string {
    return "DATEDIFF_BIG(MILLISECOND, '19700101', SYSUTCDATETIME())";
  }
}
