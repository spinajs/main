import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';
import '@spinajs/log';
import { RawQuery } from '@spinajs/orm';
import type { IDriverOptions } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

describe('postgres upsert guarded by whenSame()', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;
  const options: IDriverOptions = { Name: 'postgres-upsert-guard-test', Driver: 'orm-driver-postgres' };

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  const upsert = (update: Array<string | RawQuery>, guard?: string, alias?: string) => {
    const insert = driver.insert().into('invoice_line').values({ Id: 1, sku: 's', owner: 'a' });
    if (alias !== undefined) insert.setAlias(alias);
    const duplicate = insert.onDuplicate('Id').update(update);
    if (guard !== undefined) duplicate.whenSame(guard);
    return insert;
  };

  it('updates each column through CASE on the stored guard, and never assigns the guard column', () => {
    expect(upsert(['sku', 'owner'], 'owner').toDB()).to.deep.eq({
      expression:
        'INSERT INTO "invoice_line" ("Id","sku","owner") VALUES (?,?,?) ON CONFLICT ("Id") DO UPDATE SET "sku" = CASE WHEN "invoice_line"."owner" = EXCLUDED."owner" THEN EXCLUDED."sku" ELSE "invoice_line"."sku" END RETURNING *',
      bindings: [1, 's', 'a'],
    });
  });

  it('names the table by its alias', () => {
    expect(upsert(['sku'], 'owner', 'l').toDB().expression).to.contain('"sku" = CASE WHEN "l"."owner" = EXCLUDED."owner" THEN EXCLUDED."sku" ELSE "l"."sku" END');
  });

  it('without whenSame() compiles as before', () => {
    expect(upsert(['sku', 'owner']).toDB().expression).to.eq('INSERT INTO "invoice_line" ("Id","sku","owner") VALUES (?,?,?) ON CONFLICT ("Id") DO UPDATE SET "sku" = EXCLUDED."sku","owner" = EXCLUDED."owner" RETURNING *');
  });

  it('refuses a raw expression in the update list', () => {
    expect(() => upsert([RawQuery.create('x = 1')], 'owner').toDB()).to.throw(NotSupported);
  });

  it('refuses a guard column the insert does not write', () => {
    expect(() => upsert(['sku'], 'missing').toDB())
      .to.throw(InvalidArgument)
      .with.property('message')
      .that.contains('missing');
  });

  it('declares that its upsert honours the guard', () => {
    expect(driver.supportedFeatures().upsertGuard).to.eq(true);
  });
});
