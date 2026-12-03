import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Orm, SelectQueryBuilder } from '@spinajs/orm';
import type { ICompilerOutput, IWhereBuilder } from '@spinajs/orm';
import { Lazy } from '@spinajs/util';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function sqb(): SelectQueryBuilder {
  const connection = DI.get(Orm)!.Connections.get('sqlite')!;
  return connection.Container.resolve(SelectQueryBuilder, [connection]);
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput {
  const out = query.toDB();
  return Array.isArray(out) ? out[0] : out;
}

describe('deferred where conditions and their connectors', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('a Lazy followed by orWhere keeps the order it was written in', () => {
    const out = sql(
      sqb()
        .select('*')
        .from('users')
        .where(
          new Lazy(function (this: IWhereBuilder<unknown>) {
            this.where('a', 1);
          }),
        )
        .orWhere('b', 2),
    );

    expect(out.expression).to.equal('SELECT * FROM `users` WHERE `a` = ? OR `b` = ?');
    expect(out.bindings).to.deep.equal([1, 2]);
  });

  it('an OR written on a Lazy keeps it ORed', () => {
    const a = new Lazy(function (this: IWhereBuilder<unknown>) {
      this.where('a', 1);
    });
    const b = new Lazy(function (this: IWhereBuilder<unknown>) {
      this.where('b', 2);
    });

    expect(sql(sqb().select('*').from('users').where('c', 3).orWhere(a)).expression).to.equal('SELECT * FROM `users` WHERE `c` = ? OR `a` = ?');
    expect(sql(sqb().select('*').from('users').where(a).orWhere(b)).expression).to.equal('SELECT * FROM `users` WHERE `a` = ? OR `b` = ?');
  });

  it('an all-AND list still emits the Lazy last', () => {
    const out = sql(
      sqb()
        .select('*')
        .from('users')
        .where(
          new Lazy(function (this: IWhereBuilder<unknown>) {
            this.where('a', 1);
          }),
        )
        .where('b', 2),
    );

    expect(out.expression).to.equal('SELECT * FROM `users` WHERE `b` = ? AND `a` = ?');
    expect(out.bindings).to.deep.equal([2, 1]);
  });

  it('an OR inside a Lazy callback stays bracketed', () => {
    const out = sql(
      sqb()
        .select('*')
        .from('users')
        .where('c', 3)
        .where(
          new Lazy(function (this: IWhereBuilder<unknown>) {
            this.where('a', 1).orWhere('b', 2);
          }),
        ),
    );

    expect(out.expression).to.equal('SELECT * FROM `users` WHERE `c` = ? AND ( `a` = ? OR `b` = ? )');
    expect(out.bindings).to.deep.equal([3, 1, 2]);
  });

  it('a leading orWhere on a Lazy does not OR it onto the next statement', () => {
    const lazy = new Lazy(function (this: IWhereBuilder<unknown>) {
      this.where('a', 1);
    });

    expect(sql(sqb().select('*').from('users').orWhere(lazy).where('b', 2)).expression).to.equal('SELECT * FROM `users` WHERE `b` = ? AND `a` = ?');
  });

  it('a scope stays ANDed outside the OR next to a Lazy', () => {
    const query = sqb().select('*').from('users').whereNull('deleted_at');
    query.Statements[0].Scope = true;
    query
      .where(
        new Lazy(function (this: IWhereBuilder<unknown>) {
          this.where('a', 1);
        }),
      )
      .orWhere('b', 2);

    expect(sql(query).expression).to.equal('SELECT * FROM `users` WHERE `deleted_at` IS NULL AND ( `a` = ? OR `b` = ? )');
  });

  it('a marked Lazy (the whereExist correlation) stays last behind the group of an OR', () => {
    const query = sqb()
      .select('*')
      .from('users')
      .where(
        new Lazy(function (this: IWhereBuilder<unknown>) {
          this.where('k', 9);
        }),
      );
    query.Statements[0].Scope = true;
    query.where('a', 1).orWhere('b', 2);

    expect(sql(query).expression).to.equal('SELECT * FROM `users` WHERE ( `a` = ? OR `b` = ? ) AND `k` = ?');
  });
});
