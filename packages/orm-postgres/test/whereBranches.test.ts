import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { IDriverOptions } from '@spinajs/orm';
import { PostgresOrmDriver } from '../src/index.js';

describe('postgres where branches', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;

  beforeEach(async () => {
    const options: IDriverOptions = { Name: 'postgres-where-branches', Driver: 'orm-driver-postgres' };
    driver = await DI.resolve(PostgresOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('brackets whereAny and orWhereNone with double-quoted identifiers', () => {
    const out = driver
      .select()
      .from('users')
      .where('a', 1)
      .whereAny({ b: 2 }, function () {
        this.where('c', 3).where('d', 4);
      })
      .orWhereNone({ e: 5 }, { f: 6 })
      .toDB();

    expect(out.expression).to.contain(' WHERE "a" = ? AND ( "b" = ? OR ( "c" = ? AND "d" = ? ) ) OR NOT ( "e" = ? OR "f" = ? )');
    expect(out.bindings).to.deep.equal([1, 2, 3, 4, 5, 6]);
  });
});
