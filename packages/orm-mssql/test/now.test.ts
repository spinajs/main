import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { DI } from '@spinajs/di';

import { MsSqlClockQueryBuilder, MsSqlOrmDriver } from '../src/index.js';

describe('mssql database now', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(MsSqlOrmDriver, [{ Name: 'mssql-now-test', Driver: 'orm-driver-mssql' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('is the MSSQL clock', () => {
    expect(driver.clock()).to.be.instanceOf(MsSqlClockQueryBuilder);
  });

  it('is SYSDATETIMEOFFSET(), usable as a where value', () => {
    const out = driver.select().from('t').where('At', '<=', driver.clock().now()).toDB();

    expect(driver.clock().now().Query).to.eq('SYSDATETIMEOFFSET()');
    expect(out.expression).to.contain('[At] <= SYSDATETIMEOFFSET()');
    expect(out.bindings).to.deep.eq([]);
  });
});
