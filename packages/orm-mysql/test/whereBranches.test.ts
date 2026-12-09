import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { IDriverOptions } from '@spinajs/orm';
import { MySqlOrmDriver } from '../src/index.js';

describe('mysql where branches', function () {
  this.timeout(15000);

  let driver: MySqlOrmDriver;

  beforeEach(async () => {
    const options: IDriverOptions = { Name: 'mysql-where-branches', Driver: 'orm-driver-mysql' };
    driver = await DI.resolve(MySqlOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('brackets whereAny and orWhereNone with backtick identifiers', () => {
    const out = driver
      .select()
      .from('users')
      .where('a', 1)
      .whereAny({ b: 2 }, function () {
        this.where('c', 3).where('d', 4);
      })
      .orWhereNone({ e: 5 }, { f: 6 })
      .toDB();

    expect(out.expression).to.contain(' WHERE `a` = ? AND ( `b` = ? OR ( `c` = ? AND `d` = ? ) ) OR NOT ( `e` = ? OR `f` = ? )');
    expect(out.bindings).to.deep.equal([1, 2, 3, 4, 5, 6]);
  });
});
