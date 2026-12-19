import { SqlExpressions } from '@spinajs/orm';
import type { RowLockMode, SqlFragment } from '@spinajs/orm';

export class MySqlSqlExpressions extends SqlExpressions {
  public castText(expression: string, length?: number): string {
    return `CAST(${expression} AS CHAR${length === undefined ? '' : `(${length})`})`;
  }

  public datetimeText(expression: string): string {
    return `CAST(${expression} AS CHAR)`;
  }

  public contains(haystack: SqlFragment, needle: SqlFragment): SqlFragment {
    return { sql: `LOCATE(${needle.sql}, ${haystack.sql}) > 0`, bindings: [...needle.bindings, ...haystack.bindings] };
  }

  // Binary strings ignore the column collation (utf8mb4_0900_ai_ci folds case and accents, utf8mb4_bin trailing spaces).
  // `left` is cast too: beside a plain `left = ?` MySQL 8.4 propagates that constant into a bare `left` and folds again.
  public equalsExactly(left: string, right: SqlFragment): SqlFragment {
    return { sql: `CAST(${left} AS BINARY) = CAST(${right.sql} AS BINARY)`, bindings: [...right.bindings] };
  }

  // a zero day or month, which a relaxed sql_mode stores, reads as null
  public readableDatetime(expression: string): string {
    return `(${expression} IS NOT NULL AND DAYOFMONTH(${expression}) <> 0 AND MONTH(${expression}) <> 0)`;
  }

  public concat(...parts: string[]): string {
    return parts.length === 1 ? parts[0] : `CONCAT(${parts.join(', ')})`;
  }

  // LOCK IN SHARE MODE, not FOR SHARE: MariaDB and MySQL 5.7 only know the former
  public rowLock(mode: RowLockMode): string {
    return mode === 'update' ? 'FOR UPDATE' : 'LOCK IN SHARE MODE';
  }
}
