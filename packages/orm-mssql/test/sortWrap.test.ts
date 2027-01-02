import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { IDriverOptions, Model, ModelBase, Primary, RawQuery, SelectQueryBuilder, SortOrder, TextWrapper, Uuid } from '@spinajs/orm';
import { MsSqlOrmDriver } from '../src/index.js';

@Model('t')
class Sorted extends ModelBase {
  // @Uuid() declares the column; no table is read here
  @Primary()
  @Uuid()
  public Id: string;
}

describe('mssql sort through a wrapper', function () {
  this.timeout(15000);

  after(() => {
    DI.clearCache();
  });

  it("orders through the wrapper of the driver's own dialect", async () => {
    const options: Partial<IDriverOptions> = { Name: 'mssql-sort-test', Driver: 'orm-driver-mssql' };
    const driver = await DI.resolve(MsSqlOrmDriver, [options]);
    const out = driver.select().from('t', 'n').order({ column: 'Value', order: SortOrder.DESC, wrapper: TextWrapper, tableAlias: 'n' }).toDB();
    expect(out.expression).to.contain('ORDER BY CAST([n].[Value] AS NVARCHAR(4000)) DESC');
  });

  it("qualifies the model's own column in a select with a join, plain or wrapped", async () => {
    const options: Partial<IDriverOptions> = { Name: 'mssql-sort-join-test', Driver: 'orm-driver-mssql' };
    const driver = await DI.resolve(MsSqlOrmDriver, [options]);
    const joined = () => driver.Container.resolve(SelectQueryBuilder, [driver, Sorted]).from('t', 'n').leftJoin(RawQuery.create('o ON o.Id = n.Id'));
    expect(joined().order('Id').toDB().expression).to.contain('ORDER BY [n].[Id] ASC');
    expect(joined().order({ column: 'Id', wrapper: TextWrapper }).toDB().expression).to.contain('ORDER BY CAST([n].[Id] AS NVARCHAR(4000)) ASC');
  });
});
