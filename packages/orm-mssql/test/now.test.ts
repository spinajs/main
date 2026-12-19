import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { ClockQueryCompiler } from '@spinajs/orm';

import { MsSqlClockQueryCompiler, MsSqlOrmDriver } from '../src/index.js';

describe('mssql database now', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(MsSqlOrmDriver, [{ Name: 'mssql-now-test', Driver: 'orm-driver-mssql' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('compiles with the MSSQL clock compiler', () => {
    expect(driver.Container.resolve(ClockQueryCompiler)).to.be.instanceOf(MsSqlClockQueryCompiler);
  });

  it('is SYSDATETIMEOFFSET(), usable as a where value', () => {
    const out = driver.select().from('t').where('At', '<=', driver.clock().now()).toDB();

    expect(driver.clock().now().Query).to.eq('SYSDATETIMEOFFSET()');
    expect(out.expression).to.contain('[At] <= SYSDATETIMEOFFSET()');
    expect(out.bindings).to.deep.eq([]);
  });
});
