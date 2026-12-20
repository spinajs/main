import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import type { IDriverOptions } from '@spinajs/orm';

import { MsSqlOrmDriver } from '../src/index.js';

describe('mssql index on the connection schema', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  const driverWith = (extra?: IDriverOptions['Options']) => DI.resolve(MsSqlOrmDriver, [{ Name: 'mssql-index-schema-test', Driver: 'orm-driver-mssql', Options: extra }]);

  it('creates the index on the table of Options.Schema, where queries read it', async () => {
    const driver = await driverWith({ Schema: 'app' });

    expect(driver.index().table('t').name('ix2').unique().columns(['slug']).toDB().expression).to.eq('CREATE UNIQUE INDEX [ix2] ON [app].[t] ([slug]);');
    expect(driver.select().from('t').toDB().expression).to.eq('SELECT * FROM [app].[t]');
  });

  it('drops the index on the table of Options.Schema', async () => {
    const driver = await driverWith({ Schema: 'app' });

    expect(driver.index().table('t').name('ix2').drop().toDB().expression).to.eq('DROP INDEX [ix2] ON [app].[t]');
  });

  it('without Options.Schema names the table bare, as before', async () => {
    const driver = await driverWith();

    expect(driver.index().table('t').name('ix2').columns(['slug']).toDB().expression).to.eq('CREATE INDEX [ix2] ON [t] ([slug]);');
    expect(driver.index().table('t').name('ix2').drop().toDB().expression).to.eq('DROP INDEX [ix2] ON [t]');
  });
});
