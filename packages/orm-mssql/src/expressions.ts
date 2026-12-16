import { SqlExpressions } from '@spinajs/orm';
import type { IntervalUnit, SqlFragment } from '@spinajs/orm';

export class MsSqlSqlExpressions extends SqlExpressions {
  public castText(expression: string, length?: number): string {
    return `CAST(${expression} AS NVARCHAR(${length ?? 'MAX'}))`;
  }

  // Style 121 is `yyyy-mm-dd hh:mi:ss.mmm`; tedious would read the column as a UTC instant.
  public datetimeText(expression: string): string {
    return `CONVERT(varchar(23), ${expression}, 121)`;
  }

  public contains(haystack: SqlFragment, needle: SqlFragment): SqlFragment {
    return { sql: `CHARINDEX(${needle.sql}, ${haystack.sql}) > 0`, bindings: [...needle.bindings, ...haystack.bindings] };
  }

  // BIN2 stops case and accent folding; `=` still pads trailing spaces, which the LEN of the value with a suffix catches.
  public equalsExactly(left: string, right: SqlFragment): SqlFragment {
    return { sql: `(${left} = ${right.sql} COLLATE Latin1_General_BIN2 AND LEN(${left} + 'x') = LEN(${right.sql} + 'x'))`, bindings: [...right.bindings, ...right.bindings] };
  }

  // datetime2 and datetimeoffset hold no value outside the range the converter reads.
  public readableDatetime(expression: string): string {
    return `${expression} IS NOT NULL`;
  }

  public epochMillis(): string {
    return "DATEDIFF_BIG(MILLISECOND, '19700101', SYSUTCDATETIME())";
  }

  public concat(...parts: string[]): string {
    return parts.length === 1 ? parts[0] : `CONCAT(${parts.join(', ')})`;
  }

  public ago(amount: number, unit: IntervalUnit): string {
    const checked = this.checkedInterval(amount, unit);

    return `(DATEADD(${checked.unit}, -${checked.amount}, SYSDATETIMEOFFSET()))`;
  }

  // The lock is a table hint, which MsSqlSelectQueryCompiler writes after the table.
  public rowLock(): string {
    return '';
  }
}
