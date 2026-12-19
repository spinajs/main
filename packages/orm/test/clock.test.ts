import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI, NewInstance } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';

import { OrmDriver } from '../src/driver.js';
import { Builder, ClockExpression, ClockQueryBuilder, ClockQueryCompiler, RawQuery } from '../src/builders.js';
import { SqlExpressions } from '../src/expressions.js';
import type { IntervalUnit } from '../src/expressions.js';
import { IColumnDescriptor, ICompilerOutput, ISupportedFeature, ITransactionContext, NowExpression } from '../src/interfaces.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

class ClockDriver extends OrmDriver {
  constructor() {
    super({ Driver: 'clock-fake', Name: 'clock' });
  }
  public async execute(_builder: Builder<unknown>): Promise<unknown> {
    return [];
  }
  public async ping(): Promise<boolean> {
    return true;
  }
  public async connect(): Promise<OrmDriver> {
    return this;
  }
  public async disconnect(): Promise<OrmDriver> {
    return this;
  }
  public supportedFeatures(): ISupportedFeature {
    return { events: false, insertReturning: false };
  }
  public async tableInfo(): Promise<IColumnDescriptor[]> {
    return [];
  }
  protected async _begin(): Promise<ITransactionContext> {
    return { depth: 0 };
  }
  protected async _commit(): Promise<void> {}
  protected async _rollback(): Promise<void> {}
  protected async _savepoint(): Promise<void> {}
  protected async _releaseSavepoint(): Promise<void> {}
  protected async _rollbackToSavepoint(): Promise<void> {}
  protected async _dispose(): Promise<void> {}
}

@NewInstance()
class FixedClockCompiler extends ClockQueryCompiler {
  public now(): ICompilerOutput {
    return this.output('NOW_SQL()');
  }
  public ago(amount: number, unit: IntervalUnit): ICompilerOutput {
    return this.output(`(NOW_SQL() - ${amount} ${unit})`);
  }
}

@NewInstance()
class OtherClock extends ClockQueryBuilder {}

describe('ClockQueryBuilder', () => {
  let driver: ClockDriver;

  beforeEach(() => {
    driver = new ClockDriver();
    driver.Container = DI.child();
  });

  afterEach(async () => {
    await driver.Container.dispose();
  });

  it('driver.clock() builds a new clock per call from the driver container, with the driver', () => {
    driver.Container.register(OtherClock).as(ClockQueryBuilder);
    const a = driver.clock();
    const b = driver.clock();

    expect(a).to.be.instanceOf(OtherClock);
    expect(a).to.not.equal(b);
    expect(Reflect.get(a, 'driver')).to.equal(driver);
    expect(Reflect.get(a, 'container')).to.equal(driver.Container);
  });

  it('now() and ago() return a new ClockExpression per call with the SQL of the registered compiler, without bindings', () => {
    driver.Container.register(FixedClockCompiler).as(ClockQueryCompiler);
    const clock = driver.clock();
    const now = clock.now();
    const ago = clock.ago(7, 'day');

    expect(now).to.be.instanceOf(ClockExpression).and.instanceOf(RawQuery);
    expect(now.Query).to.equal('NOW_SQL()');
    expect(now.Bindings).to.deep.equal([]);
    expect(ago.Query).to.equal('(NOW_SQL() - 7 day)');
    expect(clock.now()).to.not.equal(now);
    expect(now.Query).to.equal('NOW_SQL()');
  });

  it('ago() refuses an amount that is not a non-negative integer and an unknown unit', () => {
    driver.Container.register(FixedClockCompiler).as(ClockQueryCompiler);
    for (const amount of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e21]) {
      expect(() => driver.clock().ago(amount, 'day')).to.throw(InvalidArgument, 'ago(): amount must be a non-negative integer');
    }
    expect(() => driver.clock().ago(1, 'week' as never)).to.throw(InvalidArgument, 'ago(): unit must be one of second, minute, hour, day');
  });

  it('epochMillis() throws NotSupported on a driver that does not implement it', async () => {
    await expect(driver.clock().epochMillis()).to.be.rejectedWith(NotSupported, 'driver clock-fake cannot read the database time');
  });

  it('the base compiler reads the driver NowExpression and SqlExpressions', () => {
    class Now extends NowExpression {
      public sql(): string {
        return 'SEAM_NOW()';
      }
    }
    class Expressions extends SqlExpressions {
      public ago(amount: number, unit: IntervalUnit): string {
        return `(SEAM_AGO ${amount} ${unit})`;
      }
    }
    driver.Container.register(Now).as(NowExpression);
    driver.Container.register(Expressions).as(SqlExpressions);

    expect(driver.clock().now().Query).to.equal('SEAM_NOW()');
    expect(driver.clock().ago(2, 'hour').Query).to.equal('(SEAM_AGO 2 hour)');
    expect(driver.now().Query).to.equal('SEAM_NOW()');
    expect(driver.ago(2, 'hour').Query).to.equal('(SEAM_AGO 2 hour)');
  });
});
