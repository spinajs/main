import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { IDriverOptions, Model, ModelBase, NumberWrapper, Primary, RawQuery, SelectQueryBuilder, SortOrder, Uuid } from '@spinajs/orm';
import { MySqlOrmDriver } from '../src/index.js';

@Model('t')
class Sorted extends ModelBase {
  // @Uuid() declares the column; no table is read here
  @Primary()
  @Uuid()
  public Id: string;
}

describe('mysql sort through a wrapper', function () {
  this.timeout(15000);

  after(() => {
    DI.clearCache();
  });

  it("orders through the wrapper of the driver's own dialect", async () => {
    const options: Partial<IDriverOptions> = { Name: 'mysql-sort-test', Driver: 'orm-driver-mysql' };
    const driver = await DI.resolve(MySqlOrmDriver, [options]);
    const out = driver.select().from('t', 'n').order({ column: 'Value', order: SortOrder.DESC, wrapper: NumberWrapper, tableAlias: 'n' }).toDB();
    expect(out.expression).to.contain('ORDER BY CAST(`n`.`Value` AS DECIMAL(65,30)) DESC');
  });

  it("qualifies the model's own column in a select with a join, plain or wrapped", async () => {
    const options: Partial<IDriverOptions> = { Name: 'mysql-sort-join-test', Driver: 'orm-driver-mysql' };
    const driver = await DI.resolve(MySqlOrmDriver, [options]);
    const joined = () => driver.Container.resolve(SelectQueryBuilder, [driver, Sorted]).from('t', 'n').leftJoin(RawQuery.create('o ON o.Id = n.Id'));
    expect(joined().order('Id').toDB().expression).to.contain('ORDER BY `n`.`Id` ASC');
    expect(joined().order({ column: 'Id', wrapper: NumberWrapper }).toDB().expression).to.contain('ORDER BY CAST(`n`.`Id` AS DECIMAL(65,30)) ASC');
  });
});
