import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Orm, SelectQueryBuilder } from '@spinajs/orm';
import type { ICompilerOutput } from '@spinajs/orm';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function sqb(): SelectQueryBuilder {
  const connection = DI.get(Orm)!.Connections.get('sqlite')!;
  return connection.Container.resolve(SelectQueryBuilder, [connection]).select('*').from('users');
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput {
  const out = query.toDB();
  return Array.isArray(out) ? out[0] : out;
}

describe('whereAny, whereAll, whereNone', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('brackets every method and keeps the connector of each', () => {
    const out = sql(
      sqb()
        .where('a', 1)
        .whereAny({ b: 2 }, function () {
          this.where('c', 3).where('d', 4);
        })
        .orWhereNone({ e: 5 }, { f: 6 }),
    );

    expect(out.expression).to.equal('SELECT * FROM `users` WHERE `a` = ? AND ( `b` = ? OR ( `c` = ? AND `d` = ? ) ) OR NOT ( `e` = ? OR `f` = ? )');
    expect(out.bindings).to.deep.equal([1, 2, 3, 4, 5, 6]);
  });

  it('an object branch with several keys is one AND bracket inside an OR', () => {
    expect(sql(sqb().whereAny({ a: 1, b: 2 }, { c: 3 })).expression).to.equal('SELECT * FROM `users` WHERE ( ( `a` = ? AND `b` = ? ) OR `c` = ? )');
  });

  it('whereAll and orWhereAll AND their branches', () => {
    expect(sql(sqb().where('x', 0).orWhereAll({ a: 1, b: 2 }, true)).expression).to.equal('SELECT * FROM `users` WHERE `x` = ? OR ( `a` = ? AND `b` = ? AND 1 = 1 )');
  });

  it('no branch: whereAny matches no row, whereAll and whereNone add nothing', () => {
    expect(sql(sqb().whereAny()).expression).to.equal('SELECT * FROM `users` WHERE 1 = 0');
    expect(sql(sqb().whereAll()).expression).to.equal('SELECT * FROM `users`');
    expect(sql(sqb().whereNone()).expression).to.equal('SELECT * FROM `users`');
  });

  it('a branch without a condition makes the OR hold for every row', () => {
    expect(sql(sqb().where('x', 0).whereAny({}, { a: 1 })).expression).to.equal('SELECT * FROM `users` WHERE `x` = ?');
    expect(sql(sqb().where('x', 0).whereNone({}, { a: 1 })).expression).to.equal('SELECT * FROM `users` WHERE `x` = ? AND 1 = 0');
  });

  it('a branch callback that adds nothing is a branch without a condition', () => {
    expect(sql(sqb().where('x', 0).whereNone(function () {}, { a: 1 })).expression).to.equal('SELECT * FROM `users` WHERE `x` = ? AND 1 = 0');
    expect(sql(sqb().where('x', 0).whereAny(function () {}, { a: 1 })).expression).to.equal('SELECT * FROM `users` WHERE `x` = ?');
  });

  it('orWhereAny ORs its bracket with what precedes', () => {
    expect(sql(sqb().where('a', 1).orWhereAny({ b: 2 }, { c: 3 })).expression).to.equal('SELECT * FROM `users` WHERE `a` = ? OR ( `b` = ? OR `c` = ? )');
  });

  it('orWhereNot negates a column or a group, ORed', () => {
    const out = sql(
      sqb()
        .where('x', 0)
        .orWhereNot('a', 1)
        .orWhereNot(function () {
          this.where('b', 2).where('c', 3);
        }),
    );

    expect(out.expression).to.equal('SELECT * FROM `users` WHERE `x` = ? OR `a` != ? OR NOT ( `b` = ? AND `c` = ? )');
    expect(out.bindings).to.deep.equal([0, 1, 2, 3]);
  });
});
