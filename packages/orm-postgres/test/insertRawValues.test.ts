import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import '@spinajs/log';
import { ICompilerOutput, IDriverOptions, RawQuery } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

describe('postgres insert with a RawQuery value', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;
  const options: IDriverOptions = { Name: 'postgres-insert-raw-test', Driver: 'orm-driver-postgres' };
  const sql = (q: { toDB(): ICompilerOutput }) => q.toDB();

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('writes the raw SQL in place of a placeholder and binds its values there', () => {
    const out = sql(driver.insert().into('users').values({ Email: RawQuery.create('LOWER(?)', ['E']), Name: 'n', Note: RawQuery.create('CONCAT(?, ?)', ['a', 'b']) }));

    expect(out).to.deep.eq({ expression: 'INSERT INTO "users" ("Email","Name","Note") VALUES (LOWER(?),?,CONCAT(?, ?))', bindings: ['E', 'n', 'a', 'b'] });
  });

  it('adds no binding for a raw value without bindings', () => {
    const out = sql(driver.insert().into('users').values({ Email: 'e', CreatedAt: RawQuery.create('CURRENT_TIMESTAMP') }));

    expect(out).to.deep.eq({ expression: 'INSERT INTO "users" ("Email","CreatedAt") VALUES (?,CURRENT_TIMESTAMP)', bindings: ['e'] });
  });

  it('writes a raw value of a later row in that row', () => {
    const out = sql(driver.insert().into('users').values([{ Email: 'a', Name: 'A' }, { Email: 'b', Name: RawQuery.create('UPPER(?)', ['y']) }]));

    expect(out).to.deep.eq({ expression: 'INSERT INTO "users" ("Email","Name") VALUES (?,?),(?,UPPER(?))', bindings: ['a', 'A', 'b', 'y'] });
  });

  it('writes the raw value in the insert part of an upsert and of an insert that skips a conflict', () => {
    const upsert = driver.insert().into('users').values({ Email: 'e', Name: RawQuery.create('UPPER(?)', ['z']) });
    upsert.onDuplicate('Email').update(['Name']);

    expect(sql(upsert)).to.deep.eq({ expression: 'INSERT INTO "users" ("Email","Name") VALUES (?,UPPER(?)) ON CONFLICT ("Email") DO UPDATE SET "Name" = EXCLUDED."Name" RETURNING *', bindings: ['e', 'z'] });
    expect(sql(driver.insert().into('users').values({ Email: 'e', Name: RawQuery.create('UPPER(?)', ['w']) }).orIgnore())).to.deep.eq({
      expression: 'INSERT INTO "users" ("Email","Name") VALUES (?,UPPER(?)) ON CONFLICT DO NOTHING',
      bindings: ['e', 'w'],
    });
  });

  it('control: an insert without a raw value compiles as before', () => {
    expect(sql(driver.insert().into('users').values([{ Email: 'a', Name: 'A' }, { Email: 'b', Name: null }]))).to.deep.eq({
      expression: 'INSERT INTO "users" ("Email","Name") VALUES (?,?),(?,NULL)',
      bindings: ['a', 'A', 'b'],
    });
  });
});
