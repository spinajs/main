/* eslint-disable @typescript-eslint/no-explicit-any */
import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { concat, outer, QueryContext, SqlExpressions } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

describe('postgres sql expressions', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;
  let expressions: SqlExpressions;

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'postgres-expr-test', Driver: 'orm-driver-postgres' } as any]);
    expressions = driver.Container.resolve(SqlExpressions);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('reads epoch milliseconds from clock_timestamp, not the transaction start', () => {
    expect(expressions.epochMillis()).to.eq('CAST(ROUND(EXTRACT(EPOCH FROM clock_timestamp()) * 1000) AS BIGINT)');
  });

  it('reads the database time with one select of that expression', async () => {
    const calls: unknown[][] = [];
    driver.executeOnDb = async (...args: unknown[]) => {
      calls.push(args);
      return [{ ms: '1767225600123' }];
    };

    expect(await driver.epochMillis()).to.eq(1767225600123);
    expect(calls).to.deep.eq([['SELECT CAST(ROUND(EXTRACT(EPOCH FROM clock_timestamp()) * 1000) AS BIGINT) AS ms', [], QueryContext.Select]]);
  });

  it('concatenates with ||', () => {
    expect(expressions.concat('?', '"Name"', '?')).to.eq('? || "Name" || ?');
    expect(expressions.concat('"Name"')).to.eq('"Name"');
  });

  it('ago() subtracts a make_interval from CURRENT_TIMESTAMP, the clock of now()', () => {
    expect(expressions.ago(7, 'day')).to.eq('(CURRENT_TIMESTAMP - make_interval(days => 7))');
    expect(driver.ago(30, 'second').Query).to.eq('(CURRENT_TIMESTAMP - make_interval(secs => 30))');
    expect(driver.ago(5, 'minute').Query).to.eq('(CURRENT_TIMESTAMP - make_interval(mins => 5))');
    expect(driver.ago(2, 'hour').Query).to.eq('(CURRENT_TIMESTAMP - make_interval(hours => 2))');
  });

  it('compares a column with a || of literals and an outer column', () => {
    const sub = driver.select().from('w', 'w').whereColumn('Key', '>=', concat('wait:', outer('Name'), '#')).whereColumn('Key', '<', concat('wait:', outer('Name'), '$'));
    const out = driver.select().from('e', 'e').whereExist(sub).toDB();
    expect(out.expression).to.contain('"w"."Key" >= ? || "e"."Name" || ? AND "w"."Key" < ? || "e"."Name" || ?');
    expect(out.bindings).to.deep.eq(['wait:', '#', 'wait:', '$']);
  });

  it('reads a datetime as readable when it is finite and inside the range of a JavaScript Date', () => {
    const out = driver
      .select()
      .from('grants', 'g')
      .whereNot(function () {
        this.whereReadableDatetime('expires_at');
      })
      .toDB();
    expect(out.expression).to.eq(`SELECT * FROM "grants" as "g" WHERE NOT ( ("g"."expires_at" IS NOT NULL AND isfinite("g"."expires_at") AND "g"."expires_at" <= '275760-09-13T00:00:00Z') )`);
    expect(out.bindings).to.deep.eq([]);
  });

  it('locks selected rows after the LIMIT', () => {
    expect(driver.select().from('t').where('Id', 1).take(1).forUpdate().toDB().expression).to.match(/LIMIT .+ FOR UPDATE$/);
    expect(driver.select().from('t').where('Id', 1).forShare().toDB().expression).to.match(/ FOR SHARE$/);
  });

  it('keeps the lock on a clone', () => {
    expect(driver.select().from('t').forUpdate().clone().toDB().expression).to.match(/ FOR UPDATE$/);
  });
});
