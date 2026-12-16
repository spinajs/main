import { SqlExpressions } from '@spinajs/orm';
import type { IntervalUnit, SqlFragment } from '@spinajs/orm';

export class SqliteSqlExpressions extends SqlExpressions {
  public castText(expression: string): string {
    return `CAST(${expression} AS TEXT)`;
  }

  // Datetimes are stored as text already.
  public datetimeText(expression: string): string {
    return expression;
  }

  public contains(haystack: SqlFragment, needle: SqlFragment): SqlFragment {
    return { sql: `instr(${haystack.sql}, ${needle.sql}) > 0`, bindings: [...haystack.bindings, ...needle.bindings] };
  }

  // A column declared COLLATE NOCASE would fold case in a plain `=`; the operand's explicit collation wins over it.
  public equalsExactly(left: string, right: SqlFragment): SqlFragment {
    return { sql: `${left} = ${right.sql} COLLATE BINARY`, bindings: [...right.bindings] };
  }

  // julianday also reads 'now', normalises an impossible day or hour 24, and skips whitespace, a doubled 'T', a NUL and
  // a space before the zone; the converter reads none of them.
  public readableDatetime(expression: string): string {
    const conditions = [
      `julianday(${expression}) IS NOT NULL`,
      `date(substr(${expression}, 1, 10), '+0 days') = substr(${expression}, 1, 10)`,
      `trim(${expression}, char(32, 9, 10, 11, 12, 13)) = ${expression}`,
      `(length(${expression}) = 10 OR ${expression} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]*')`,
      `substr(${expression}, 12, 2) <> '24'`,
      `NOT (substr(${expression}, 11, 1) = 'T' AND instr(${expression}, ' ') > 0)`,
      `instr(${expression}, '  ') = 0`,
      `length(CAST(${expression} AS BLOB)) = length(${expression})`,
    ];
    return `(${conditions.join(' AND ')})`;
  }

  public epochMillis(): string {
    return "CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)";
  }

  public concat(...parts: string[]): string {
    return parts.join(' || ');
  }

  // the text SqliteNowExpression and the ISO datetime converter write, so the columns compare as text
  public ago(amount: number, unit: IntervalUnit): string {
    const checked = this.checkedInterval(amount, unit);

    return `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${checked.amount} ${checked.unit}s'))`;
  }

  public rowLock(): string {
    return '';
  }
}
