import 'mocha';
import { expect } from 'chai';
// Registers the concrete logger, as every suite in this package does.
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { InvalidArgument } from '@spinajs/exceptions';
import { ICompilerOutput, Orm, RawQuery, SelectQueryBuilder } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function compiled(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput {
  return query.toDB() as ICompilerOutput;
}

function users() {
  const connection = DI.get(Orm)!.Connections.get('sqlite')!;
  return connection.Container.resolve(SelectQueryBuilder, [connection]).select('*').from('users');
}

function refusal(method: string): string {
  return `${method}() takes an array of exactly two values, none of them null, undefined, NaN or a RawQuery; for a raw range use where(column, 'between', RawQuery.create('? AND ?', [from, to]))`;
}

// `any`: the typed API takes an array; these are the values that arrive through untyped code.
const NOT_A_PAIR: [string, () => any][] = [
  ['undefined', () => undefined],
  ['null', () => null],
  ['[]', () => []],
  ['[1]', () => [1]],
  ['[1, 2, 3]', () => [1, 2, 3]],
  ['[1, null]', () => [1, null]],
  ['[1, undefined]', () => [1, undefined]],
  ['[1, NaN]', () => [1, NaN]],
  ['a RawQuery', () => RawQuery.create('? AND ?', [1, 2])],
  ['a pair of RawQuery', () => [RawQuery.create('1'), RawQuery.create('2')]],
];

describe('whereBetween() and whereNotBetween() with their value', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  for (const [label, value] of NOT_A_PAIR) {
    it(`refuses ${label}`, () => {
      expect(() => users().whereBetween('id', value())).to.throw(InvalidArgument, refusal('whereBetween'));
      expect(() => users().whereNotBetween('id', value())).to.throw(InvalidArgument, refusal('whereNotBetween'));
    });
  }

  it('does not echo the refused value', () => {
    const large = ['x'.repeat(10_000)];

    expect(() => users().whereBetween('id', large))
      .to.throw(InvalidArgument)
      .with.property('message')
      .that.does.not.contain('xxxx');
  });

  it('compiles a pair of numbers as before', () => {
    const between = compiled(users().whereBetween('id', [1, 2]));
    const notBetween = compiled(users().whereNotBetween('id', [1, 2]));

    expect(between.expression).to.eq('SELECT * FROM `users` WHERE `id` BETWEEN ? AND ?');
    expect(between.bindings).to.deep.eq([1, 2]);
    expect(notBetween.expression).to.eq('SELECT * FROM `users` WHERE `id` NOT BETWEEN ? AND ?');
    expect(notBetween.bindings).to.deep.eq([1, 2]);
  });

  it('compiles a pair of strings and of bigints as before', () => {
    expect(compiled(users().whereBetween('Name', ['a', 'b'])).bindings).to.deep.eq(['a', 'b']);
    expect(compiled(users().whereBetween('id', [1n, 2n])).bindings).to.deep.eq([1n, 2n]);
  });

  it('binds a DateTime pair as where(column, between) does', () => {
    const from = DateTime.fromISO('2026-01-01T00:00:00Z');
    const to = DateTime.fromISO('2026-02-01T00:00:00Z');

    expect(compiled(users().whereBetween('CreatedAt', [from, to]))).to.deep.eq(compiled(users().where('CreatedAt', 'between', [from, to])));
    expect(compiled(users().whereBetween('CreatedAt', [from, to])).bindings).to.deep.eq(['2026-01-01 00:00:00.000', '2026-02-01 00:00:00.000']);
  });

  it('keeps the raw range of where(column, between, RawQuery), the form the refusal names', () => {
    const result = compiled(users().where('id', 'between', RawQuery.create('? AND ?', [1, 2])));

    expect(result.expression).to.eq('SELECT * FROM `users` WHERE `id` BETWEEN ? AND ?');
    expect(result.bindings).to.deep.eq([1, 2]);
  });
});
