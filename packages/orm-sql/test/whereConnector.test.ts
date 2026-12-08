import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Orm, RawQuery, SelectQueryBuilder } from '@spinajs/orm';
import type { ICompilerOutput } from '@spinajs/orm';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function sqb(): SelectQueryBuilder {
  const connection = DI.get(Orm)!.Connections.get('sqlite')!;
  return connection.Container.resolve(SelectQueryBuilder, [connection]);
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput {
  const out = query.toDB();
  return Array.isArray(out) ? out[0] : out;
}

describe('where connectors carry no pending state', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('orWhere(null) and orWhere(undefined) add nothing and leave no OR for the next statement', () => {
    const out = sql(sqb().select('*').from('users').where('a', 1).orWhere(null).orWhere(undefined).where('b', 2));

    expect(out.expression).to.equal('SELECT * FROM `users` WHERE `a` = ? AND `b` = ?');
    expect(out.bindings).to.deep.equal([1, 2]);
  });

  it('a clone does not inherit an OR from a call that added nothing', () => {
    const query = sqb().select('*').from('users').where('a', 1);
    query.orWhere(null);

    expect(sql(query.clone().where('b', 2)).expression).to.equal('SELECT * FROM `users` WHERE `a` = ? AND `b` = ?');
  });

  it('orWhere with an object of several keys is one group', () => {
    const out = sql(sqb().select('*').from('users').where('x', 0).orWhere({ a: 1, b: 2 }).where('y', 3));

    expect(out.expression).to.equal('SELECT * FROM `users` WHERE `x` = ? OR ( `a` = ? AND `b` = ? ) AND `y` = ?');
    expect(out.bindings).to.deep.equal([0, 1, 2, 3]);
  });

  it('orWhere with an object of one key ORs that key, whatever its value', () => {
    expect(sql(sqb().select('*').from('users').where('x', 0).orWhere({ a: 1 })).expression).to.equal('SELECT * FROM `users` WHERE `x` = ? OR `a` = ?');
    expect(sql(sqb().select('*').from('users').where('x', 0).orWhere({ a: null })).expression).to.equal('SELECT * FROM `users` WHERE `x` = ? OR `a` IS NULL');
    expect(sql(sqb().select('*').from('users').where('x', 0).orWhere({ a: [1, 2] })).expression).to.equal('SELECT * FROM `users` WHERE `x` = ? OR ( `a` IN (?,?) )');
  });

  it('where and andWhere with an object still AND every key flat', () => {
    expect(sql(sqb().select('*').from('users').where({ a: 1, b: 2 }).orWhere('c', 3)).expression).to.equal('SELECT * FROM `users` WHERE `a` = ? AND `b` = ? OR `c` = ?');
    expect(sql(sqb().select('*').from('users').where('c', 3).andWhere({ a: 1, b: 2 })).expression).to.equal('SELECT * FROM `users` WHERE `c` = ? AND `a` = ? AND `b` = ?');
  });

  it('every argument form of orWhere() carries its OR', () => {
    const out = sql(
      sqb()
        .select('*')
        .from('users')
        .where('a', 1)
        .orWhere('b', null)
        .orWhere(true)
        .orWhere(RawQuery.create('c = 3'))
        .orWhere('d', 'in', [])
        .orWhere(function () {
          this.where('e', 5);
        }),
    );

    expect(out.expression).to.equal('SELECT * FROM `users` WHERE `a` = ? OR `b` IS NULL OR 1 = 1 OR c = 3 OR 1 = 0 OR ( `e` = ? )');
    expect(out.bindings).to.deep.equal([1, 5]);
  });

  it('keeps the two- and three-argument forms', () => {
    const out = sql(sqb().select('*').from('users').where('a', 1).orWhere('b', '>', 2).orWhere('c', '=', null).orWhere('d', '!=', null));

    expect(out.expression).to.equal('SELECT * FROM `users` WHERE `a` = ? OR `b` > ? OR `c` IS NULL OR `d` IS NOT NULL');
    expect(out.bindings).to.deep.equal([1, 2]);
  });
});
