import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';

import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { LiteralQuoter } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

describe('postgres array literals', function () {
  this.timeout(15000);

  let quoter: LiteralQuoter;

  beforeEach(async () => {
    const driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'postgres-array-literal-test', Driver: 'orm-driver-postgres' } as any]);
    quoter = driver.Container.resolve<LiteralQuoter>(LiteralQuoter);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('writes strings as double-quoted elements of one string literal', () => {
    expect(quoter.quote(['a', 'b'])).to.eq(`'{"a","b"}'`);
  });

  it('writes an empty array as {}', () => {
    expect(quoter.quote([])).to.eq(`'{}'`);
  });

  it('escapes a double quote and a backslash in an element, then quotes the whole literal like a string', () => {
    expect(quoter.quote(['a"b'])).to.eq(String.raw` E'{"a\\"b"}'`);
    expect(quoter.quote(['a\\b'])).to.eq(String.raw` E'{"a\\\\b"}'`);
  });

  it('doubles a single quote in an element', () => {
    expect(quoter.quote([`it's`, `'; DROP TABLE x; --`])).to.eq(`'{"it''s","''; DROP TABLE x; --"}'`);
  });

  it('keeps array syntax inside an element as text', () => {
    expect(quoter.quote(['a,b', ' {x} ', ''])).to.eq(`'{"a,b"," {x} ",""}'`);
  });

  it('writes null and undefined as a NULL element, and the string NULL as text', () => {
    expect(quoter.quote(['a', null, undefined, 'NULL'])).to.eq(`'{"a",NULL,NULL,"NULL"}'`);
  });

  it('writes numbers, bigints and booleans as their scalar literals', () => {
    expect(quoter.quote([1, -1.5, 10n])).to.eq(`'{"1","-1.5","10"}'`);
    expect(quoter.quote([true, false])).to.eq(`'{"TRUE","FALSE"}'`);
  });

  it('writes dates through the datetime converter, as a scalar date is', () => {
    const at = new Date(Date.UTC(2026, 9, 19, 12, 0, 0, 123));

    expect(quoter.quote([at, DateTime.fromJSDate(at)])).to.eq(`'{"2026-10-19T12:00:00.123Z","2026-10-19T12:00:00.123Z"}'`);
  });

  it('refuses an element it cannot write', () => {
    expect(() => quoter.quote([NaN])).to.throw(InvalidArgument);
    expect(() => quoter.quote([['a']])).to.throw(InvalidArgument, /nested array/);
    expect(() => quoter.quote([{}])).to.throw(InvalidArgument, /Object/);
    expect(() => quoter.quote([Buffer.from('x')])).to.throw(InvalidArgument, /Buffer/);
  });
});
