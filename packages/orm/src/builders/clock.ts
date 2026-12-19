import { Container, Inject, NewInstance } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';

import type { OrmDriver } from '../driver.js';
import { INTERVAL_UNITS, SqlExpressions } from '../expressions.js';
import type { IntervalUnit } from '../expressions.js';
import { NowExpression } from '../interfaces.js';
import type { ICompilerOutput } from '../interfaces.js';
import { RawQuery } from './raw.js';

/** The database time as SQL of one connection's dialect; a `RawQuery`, so it goes wherever one does. */
export class ClockExpression extends RawQuery {}

/**
 * The SQL of the database clock in one dialect. Each engine registers its subclass `.as(ClockQueryCompiler)` in
 * `resolve()`. `ClockQueryBuilder` validates the arguments before they reach a compiler.
 */
@NewInstance()
@Inject(Container)
export class ClockQueryCompiler {
  constructor(protected container: Container) {}

  /** The current instant, comparable with the datetime columns the ORM creates. */
  public now(): ICompilerOutput {
    return this.output(this.container.resolve<NowExpression>(NowExpression).sql());
  }

  /** `now()` less `amount` units, in parentheses so it splices into larger expressions; `amount` is written into the SQL. */
  public ago(amount: number, unit: IntervalUnit): ICompilerOutput {
    return this.output(this.container.resolve(SqlExpressions).ago(amount, unit));
  }

  /** A statement that reads the current instant in epoch milliseconds into the column `ms`, when it runs rather than when its transaction began. */
  public epochMillis(): ICompilerOutput {
    return this.output(`SELECT ${this.container.resolve(SqlExpressions).epochMillis()} AS ms`);
  }

  protected output(expression: string): ICompilerOutput {
    return { expression, bindings: [] };
  }
}

/**
 * The database clock of one connection, `driver.clock()`. It validates what it is asked and takes the SQL from the
 * connection's `ClockQueryCompiler`; a driver that can run the read registers a subclass that implements `epochMillis()`.
 */
@NewInstance()
@Inject(Container)
export class ClockQueryBuilder<D extends OrmDriver = OrmDriver> {
  constructor(
    protected container: Container,
    protected driver: D,
  ) {}

  /** The current instant: `where('expires_at', '>', driver.clock().now())`, or `.Query` inside raw SQL. On PostgreSQL that is the start of the transaction. */
  public now(): ClockExpression {
    return toExpression(this.compiler().now());
  }

  /** `now()` less `amount` units, computed by the database, so an event body re-evaluates it on every run. */
  public ago(amount: number, unit: IntervalUnit): ClockExpression {
    checkInterval(amount, unit);
    return toExpression(this.compiler().ago(amount, unit));
  }

  /** The current instant in epoch milliseconds, read when the statement runs rather than when its transaction began. */
  public async epochMillis(): Promise<number> {
    throw new NotSupported(`driver ${this.driver.Options.Driver} cannot read the database time`);
  }

  protected compiler(): ClockQueryCompiler {
    return this.container.resolve(ClockQueryCompiler);
  }
}

function toExpression(compiled: ICompilerOutput): ClockExpression {
  return new ClockExpression(compiled.expression ?? '', compiled.bindings ?? []);
}

// `amount` is written into the SQL.
function checkInterval(amount: number, unit: IntervalUnit): void {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new InvalidArgument(`ago(): amount must be a non-negative integer, got ${amount}`);
  }
  if (!INTERVAL_UNITS.includes(unit)) {
    throw new InvalidArgument(`ago(): unit must be one of ${INTERVAL_UNITS.join(', ')}, got ${String(unit)}`);
  }
}
