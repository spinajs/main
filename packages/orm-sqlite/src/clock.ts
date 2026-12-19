import { NewInstance } from '@spinajs/di';
import type { IntervalUnit } from '@spinajs/orm';
import { SqlClockQueryBuilder } from '@spinajs/orm-sql';

/** The text the datetime converter writes, so stored values compare with it as text. */
export const SQLITE_NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

@NewInstance()
export class SqliteClockQueryBuilder extends SqlClockQueryBuilder {
  protected nowSql(): string {
    return SQLITE_NOW_SQL;
  }

  // the text format of now(), so the columns compare as text
  protected agoSql(amount: number, unit: IntervalUnit): string {
    return `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${amount} ${unit}s'))`;
  }

  protected epochMillisSql(): string {
    return "CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)";
  }
}
