import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import '@spinajs/log';
import { IDriverOptions, RawQuery } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

describe('postgres update with a RawQuery value', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;
  const options: IDriverOptions = { Name: 'postgres-update-raw-test', Driver: 'orm-driver-postgres' };

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('writes the raw SQL as the column value, its bindings in place and before the WHERE bindings', () => {
    const out = driver
      .update()
      .in('users')
      .update({ Counter: RawQuery.create('"Counter" + ? * ?', [2, 3]), Name: 'n', Code: RawQuery.create('UPPER(?)', ['c']) })
      .where('Email', 'e')
      .toDB();

    expect(out).to.deep.eq({ expression: 'UPDATE "users" SET "Counter" = "Counter" + ? * ?,"Name" = ?,"Code" = UPPER(?) WHERE "Email" = ?', bindings: [2, 3, 'n', 'c', 'e'] });
  });

  it('adds no binding for a raw value without bindings', () => {
    expect(driver.update().in('users').update({ SeenAt: RawQuery.create('CURRENT_TIMESTAMP') }).where('Email', 'e').toDB()).to.deep.eq({
      expression: 'UPDATE "users" SET "SeenAt" = CURRENT_TIMESTAMP WHERE "Email" = ?',
      bindings: ['e'],
    });
  });

  it('control: an update without a raw value compiles as before', () => {
    expect(driver.update().in('users').update({ Name: 'n' }).increment('Counter', 1).where('Email', 'e').toDB()).to.deep.eq({
      expression: 'UPDATE "users" SET "Name" = ?,"Counter" = "Counter" + ? WHERE "Email" = ?',
      bindings: ['n', 1, 'e'],
    });
  });
});
