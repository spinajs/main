import { Autoinject, Container, IContainer, Inject, NewInstance } from '@spinajs/di';
import { IdentifierQuoter, InSetStatement, IQueryStatement, IQueryStatementResult, NowExpression } from '@spinajs/orm';
import { _columnWrap, SqlLiteralQuoter, SqlTextWrapper } from '@spinajs/orm-sql';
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
export class MySqlInSetStatement extends InSetStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public build(): IQueryStatementResult {
    const column = _columnWrap(this.Quoter, this._column, this._tableAlias, this.IsAggregate);
    const bindings: string[] = [];

    const expressions = this.values().map((value) => {
      bindings.push(value);
      return `(FIND_IN_SET(?, ${column}) > 0)`;
    });

    return {
      Bindings: bindings,
      Statements: [this.combine(expressions)],
    };
  }

  public clone(): IQueryStatement {
    const clone = new MySqlInSetStatement(this._column, this._val, this._not, this._tableAlias!, this._model);
    // a hand-constructed clone never goes through the container, so the injected
    // quoter has to be carried over explicitly
    clone.Quoter = this.Quoter;
    clone.Boolean = this.Boolean;

    return clone;
  }
}

@NewInstance()
@Inject(Container)
export class MySqlLiteralQuoter extends SqlLiteralQuoter {
  constructor(container: IContainer) {
    super(container);
  }

  // mysql reads a backslash inside a literal as an escape, so doubling quotes alone is not enough
  protected quoteString(value: string): string {
    return mysql.escape(value);
  }
}

/**
 * Now in a `TimeZone: 'UTC'` connection. A column default cannot call UTC_TIMESTAMP, so `default().dateTime()`
 * stays CURRENT_TIMESTAMP(3), which is the same instant in the UTC session the driver opens.
 */
export class MySqlNowExpression extends NowExpression {
  public sql(): string {
    return 'UTC_TIMESTAMP(3)';
  }
}

/** Now as the session wall clock, the clock datetimes are written in when the connection is not pinned to UTC. */
export class MySqlSessionNowExpression extends NowExpression {
  public sql(): string {
    return 'NOW(3)';
  }
}

/** TEXT is no CAST target in MySQL. */
@NewInstance()
export class MySqlTextWrapper extends SqlTextWrapper {
  protected textType(): string {
    return 'CHAR';
  }
}
