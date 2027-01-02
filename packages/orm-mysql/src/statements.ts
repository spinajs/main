import { NewInstance } from '@spinajs/di';
import { _columnWrap, SqlDateTimeWrapper, SqlInSetStatement, SqlLiteralQuoter, SqlNumberWrapper, SqlTextWrapper } from '@spinajs/orm-sql';
import * as mysql from 'mysql2';

/**
 * Membership test against a delimited `@Set()` column, MySQL dialect.
 *
 * `FIND_IN_SET` is exactly this operation, and it lived in `@spinajs/orm-sql` — the
 * package every driver inherits from — until it was found reaching SQLite, where the
 * function does not exist and every query using it failed. It belongs here, with the
 * dialect that has it.
 */
@NewInstance()
export class MySqlInSetStatement extends SqlInSetStatement {
  protected membership(column: string, value: string): { sql: string; bindings: string[] } {
    return { sql: `(FIND_IN_SET(?, ${column}) > 0)`, bindings: [value] };
  }
}

@NewInstance()
export class MySqlLiteralQuoter extends SqlLiteralQuoter {
  // mysql reads a backslash inside a literal as an escape, so doubling quotes alone is not enough
  protected quoteString(value: string): string {
    return mysql.escape(value);
  }
}

/** MySQL has no DATETIME() function, and a cast without a precision rounds to the second. */
@NewInstance()
export class MySqlDateTimeWrapper extends SqlDateTimeWrapper {
  public wrap(): string {
    return `CAST(${_columnWrap(this.Quoter, this._value as string, this._tableAlias)} AS DATETIME(6))`;
  }
}

/** TEXT is no CAST target in MySQL. */
@NewInstance()
export class MySqlTextWrapper extends SqlTextWrapper {
  protected textType(): string {
    return 'CHAR';
  }
}

/** The widest DECIMAL of MySQL: it keeps 30 digits after the point. */
@NewInstance()
export class MySqlNumberWrapper extends SqlNumberWrapper {
  protected cast(column: string): string {
    return `CAST(${column} AS DECIMAL(65,30))`;
  }
}
