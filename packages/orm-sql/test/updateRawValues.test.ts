import 'mocha';
import { expect } from 'chai';
// Registers the concrete logger, as every suite in this package does.
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Orm, RawQuery } from '@spinajs/orm';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function connection(): FakeSqliteDriver {
  return DI.get(Orm)!.Connections.get('sqlite') as FakeSqliteDriver;
}

describe('update with a RawQuery value', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('writes the raw SQL as the column value and binds its values in place, before the WHERE bindings', () => {
    const out = connection()
      .update()
      .in('t')
      .update({ a: RawQuery.create('a + ? * ?', [2, 3]), b: 'b' })
      .where('id', 1)
      .toDB();

    expect(out).to.deep.eq({ expression: 'UPDATE `t` SET `a` = a + ? * ?,`b` = ? WHERE `id` = ?', bindings: [2, 3, 'b', 1] });
  });

  it('writes every raw value of the SET list', () => {
    const out = connection()
      .update()
      .in('t')
      .update({ a: 'a', b: RawQuery.create('UPPER(?)', ['x']), c: RawQuery.create('LOWER(?)', ['Y']) })
      .where('id', 1)
      .toDB();

    expect(out).to.deep.eq({ expression: 'UPDATE `t` SET `a` = ?,`b` = UPPER(?),`c` = LOWER(?) WHERE `id` = ?', bindings: ['a', 'x', 'Y', 1] });
  });

  it('adds no binding for a raw value without bindings', () => {
    expect(connection().update().in('t').update({ a: RawQuery.create('CURRENT_TIMESTAMP') }).where('id', 1).toDB()).to.deep.eq({
      expression: 'UPDATE `t` SET `a` = CURRENT_TIMESTAMP WHERE `id` = ?',
      bindings: [1],
    });
  });

  it('keeps an increment after the raw value', () => {
    expect(connection().update().in('t').update({ a: RawQuery.create('UPPER(?)', ['x']) }).increment('n', 2).where('id', 1).toDB()).to.deep.eq({
      expression: 'UPDATE `t` SET `a` = UPPER(?),`n` = `n` + ? WHERE `id` = ?',
      bindings: ['x', 2, 1],
    });
  });

  it('control: an update without a raw value and an increment compile as before', () => {
    expect(connection().update().in('t').update({ a: 'a', b: null }).where('id', 1).toDB()).to.deep.eq({ expression: 'UPDATE `t` SET `a` = ?,`b` = ? WHERE `id` = ?', bindings: ['a', null, 1] });
    expect(connection().update().in('t').increment('n', 2).where('id', 1).toDB()).to.deep.eq({ expression: 'UPDATE `t` SET `n` = `n` + ? WHERE `id` = ?', bindings: [2, 1] });
  });

  it("control: an upsert's raw update entries compile as before", () => {
    const upsert = connection().insert().into('t').values({ a: 'a', b: 'b' });
    upsert.onDuplicate('a').update([RawQuery.create('`b` = ?', ['c'])]);

    expect(upsert.toDB()).to.deep.eq({ expression: 'INSERT INTO `t` (`a`,`b`) VALUES (?,?) ON DUPLICATE KEY UPDATE `b` = ?', bindings: ['a', 'b', 'c'] });
  });
});
