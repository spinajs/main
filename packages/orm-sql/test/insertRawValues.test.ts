import 'mocha';
import { expect } from 'chai';
import * as sinon from 'sinon';
// Registers the concrete logger, as every suite in this package does.
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Orm, RawQuery } from '@spinajs/orm';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function connection(): FakeSqliteDriver {
  return DI.get(Orm)!.Connections.get('sqlite') as FakeSqliteDriver;
}

describe('insert and update of a plain boolean', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('converts false like true', () => {
    expect(connection().insert().into('t').values([{ a: true }, { a: false }]).toDB()).to.deep.include({ bindings: [1, 0] });
    expect(connection().update().in('t').update({ a: false }).where('a', true).toDB()).to.deep.include({ bindings: [0, 1] });
  });
});

describe('insert with a RawQuery value', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('writes the raw SQL in place of its placeholder and binds its values in statement order', () => {
    const out = connection()
      .insert()
      .into('t')
      .values({ a: RawQuery.create('LOWER(?)', ['A']), b: 'b', c: RawQuery.create('CONCAT(?, ?)', ['x', 'y']), d: 'd' })
      .toDB();

    expect(out).to.deep.eq({ expression: 'INSERT INTO `t` (`a`,`b`,`c`,`d`) VALUES (LOWER(?),?,CONCAT(?, ?),?)', bindings: ['A', 'b', 'x', 'y', 'd'] });
  });

  it('adds no binding for a raw value without bindings', () => {
    expect(connection().insert().into('t').values({ a: 'a', b: RawQuery.create('CURRENT_TIMESTAMP') }).toDB()).to.deep.eq({
      expression: 'INSERT INTO `t` (`a`,`b`) VALUES (?,CURRENT_TIMESTAMP)',
      bindings: ['a'],
    });
  });

  it('writes a raw value in the row that holds it, next to a plain value of the same column in another row', () => {
    const out = connection()
      .insert()
      .into('t')
      .values([
        { a: 'a1', b: 'b1' },
        { a: RawQuery.create('UPPER(?)', ['a2']), b: 'b2' },
      ])
      .toDB();

    expect(out).to.deep.eq({ expression: 'INSERT INTO `t` (`a`,`b`) VALUES (?,?),(UPPER(?),?)', bindings: ['a1', 'b1', 'a2', 'b2'] });
  });

  it('binds the values of an upsert in order: the inserted row, then the raw update entries', () => {
    const upsert = connection()
      .insert()
      .into('t')
      .values({ a: 'a', b: RawQuery.create('UPPER(?)', ['b']) });
    upsert.onDuplicate('a').update([RawQuery.create('`c` = ?', ['c'])]);

    expect(upsert.toDB()).to.deep.eq({ expression: 'INSERT INTO `t` (`a`,`b`) VALUES (?,UPPER(?)) ON DUPLICATE KEY UPDATE `c` = ?', bindings: ['a', 'b', 'c'] });
  });

  it('splits by the bindings a raw value adds, not by the column count', async () => {
    const driver = connection();
    Object.defineProperty(driver, 'MaxBindings', { value: 6 });
    Object.defineProperty(driver, 'MaxInsertRows', { value: Infinity });
    const executed: unknown[][] = [];
    sinon.stub(driver, 'executeOnDb').callsFake(async (_stmt: string | object, params: unknown[] = []) => {
      executed.push(params);
      return { RowsAffected: 1, LastInsertId: executed.length, Returning: [] };
    });
    const row = (i: number) => ({ a: `a${i}`, b: RawQuery.create('f(?, ?, ?)', [i, i, i]) });

    await driver.insert().into('t').values([row(1), row(2), row(3)]);

    expect(executed).to.deep.eq([
      ['a1', 1, 1, 1],
      ['a2', 2, 2, 2],
      ['a3', 3, 3, 3],
    ]);
  });

  it('control: an insert without a raw value compiles as before', () => {
    expect(connection().insert().into('t').values([{ a: 'a', b: 'b' }, { a: 'c', b: null }]).toDB()).to.deep.eq({
      expression: 'INSERT INTO `t` (`a`,`b`) VALUES (?,?),(?,NULL)',
      bindings: ['a', 'b', 'c'],
    });
  });
});
