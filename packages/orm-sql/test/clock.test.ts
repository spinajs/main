import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { DI, NewInstance } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ClockQueryCompiler, Orm, QueryContext } from '@spinajs/orm';
import type { ICompilerOutput } from '@spinajs/orm';

import { SqlClockQueryBuilder } from '../src/index.js';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

@NewInstance()
class FixedEpochCompiler extends ClockQueryCompiler {
  public epochMillis(): ICompilerOutput {
    return { expression: 'SELECT EPOCH_MS(?) AS ms', bindings: [3] };
  }
}

describe('SqlClockQueryBuilder', () => {
  let driver: FakeSqliteDriver;
  let calls: unknown[][];

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    const connection = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!(connection instanceof FakeSqliteDriver)) throw new Error('the fixture connection is not a FakeSqliteDriver');
    driver = connection;
    driver.Container.register(FixedEpochCompiler).as(ClockQueryCompiler);
    calls = [];
    driver.executeOnDb = async (...args: unknown[]) => {
      calls.push(args);
      return [{ ms: '1767225600123' }];
    };
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('is the clock of a SQL driver and runs the compiled epoch read as one statement', async () => {
    expect(driver.clock()).to.be.instanceOf(SqlClockQueryBuilder);
    expect(await driver.clock().epochMillis()).to.equal(1767225600123);
    expect(calls).to.deep.equal([['SELECT EPOCH_MS(?) AS ms', [3], QueryContext.Select]]);
  });
});
