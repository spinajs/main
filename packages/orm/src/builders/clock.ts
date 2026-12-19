import { Container, Inject, NewInstance } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';

import type { OrmDriver } from '../driver.js';
import { INTERVAL_UNITS } from '../expressions.js';
import type { IntervalUnit } from '../expressions.js';
import { RawQuery } from './raw.js';

/** The database time as SQL of one connection's dialect; a `RawQuery`, so it goes wherever one does. */
export class ClockExpression extends RawQuery {}

/**
 * The database clock of one connection, `driver.clock()`. Each engine registers its subclass `.as(ClockQueryBuilder)`
 * in `resolve()`; what an engine does not implement throws `NotSupported`.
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
    return new ClockExpression(this.nowSql());
  }

  /** `now()` less `amount` units, computed by the database, so an event body re-evaluates it on every run. */
  public ago(amount: number, unit: IntervalUnit): ClockExpression {
    checkInterval(amount, unit);
    return new ClockExpression(this.agoSql(amount, unit));
  }

  /** The current instant in epoch milliseconds, read when the statement runs rather than when its transaction began. */
  public async epochMillis(): Promise<number> {
    throw new NotSupported(`driver ${this.driver.Options.Driver} cannot read the database time`);
  }

  protected nowSql(): string {
    throw this.unsupported('now');
  }

  protected agoSql(_amount: number, _unit: IntervalUnit): string {
    throw this.unsupported('ago');
  }

  protected unsupported(name: string): NotSupported {
    return new NotSupported(`ClockQueryBuilder.${name} is not supported by driver ${this.driver.Options.Driver}`);
  }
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
