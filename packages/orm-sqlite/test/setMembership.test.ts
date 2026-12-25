import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { SqliteOrmDriver } from '../src/index.js';

describe('sqlite whereInSet', () => {
  afterEach(() => DI.clearCache());

  it('compiles a query and its copy to the native test, with one binding per value', async () => {
    const driver = await DI.resolve(SqliteOrmDriver, [{ Name: 'sqlite-set-test', Driver: 'orm-driver-sqlite' }]);
    const query = driver.select().from('t').whereInSet('roles', ['a', 'b_1']).whereNotInSet('roles', ['c']).setAlias('k');

    for (const compiled of [query.toDB(), query.clone().toDB()]) {
      expect(compiled.expression).to.contain("WHERE ((instr(',' || IFNULL(`k`.`roles`, '') || ',', ?) > 0) OR (instr(',' || IFNULL(`k`.`roles`, '') || ',', ?) > 0)) AND (NOT (instr(',' || IFNULL(`k`.`roles`, '') || ',', ?) > 0))");
      expect(compiled.bindings).to.deep.equal([',a,', ',b_1,', ',c,']);
    }
  });
});
