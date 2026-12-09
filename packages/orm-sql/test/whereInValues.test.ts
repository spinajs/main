import 'mocha';
import { expect } from 'chai';
// Registers the concrete logger, as every suite in this package does.
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, ICompilerOutput, Json, Model, ModelBase, Orm, Primary, SelectQueryBuilder } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

@Connection('sqlite')
@Model('gap_in_json')
class GapInJson extends ModelBase {
  @Primary()
  public Id: number;

  @Json()
  public Data: unknown;
}

function compiled(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput {
  return query.toDB() as ICompilerOutput;
}

function sqb() {
  const connection = DI.get(Orm)!.Connections.get('sqlite')!;
  return connection.Container.resolve(SelectQueryBuilder, [connection]);
}

describe('whereIn values', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('converts Date and DateTime values exactly like where() does', () => {
    const at = new Date('2022-07-21T09:35:31.820Z');
    const expected = compiled(sqb().select('*').from('users').where('CreatedAt', at)).bindings![0];

    const result = compiled(sqb().select('*').from('users').whereIn('CreatedAt', [at, DateTime.fromJSDate(at)]));

    expect(result.expression).to.eq('SELECT * FROM `users` WHERE `CreatedAt` IN (?,?)');
    expect(result.bindings).to.deep.eq([expected, expected]);
  });

  it('converts whereNotIn values too', () => {
    const at = new Date('2022-07-21T09:35:31.820Z');
    const expected = compiled(sqb().select('*').from('users').where('CreatedAt', at)).bindings![0];

    expect(compiled(sqb().select('*').from('users').whereNotIn('CreatedAt', [at])).bindings).to.deep.eq([expected]);
  });

  it("converts through the model column's declared converter", () => {
    const result = compiled(GapInJson.query().whereIn('Data', [{ a: 1 }]));

    expect(result.bindings).to.deep.eq(['{"a":1}']);
  });

  it('keeps a long list expanded when the dialect has no single-parameter form', () => {
    const result = compiled(
      sqb()
        .select('*')
        .from('users')
        .whereIn(
          'id',
          Array.from({ length: 1500 }, (_, i) => i),
        ),
    );

    expect(result.bindings).to.have.length(1500);
    expect(result.expression).to.contain('`id` IN (?,?,');
  });

  it('keeps its own class when cloned', () => {
    const query = sqb().select('*').from('users').whereIn('id', [1, 2]);

    expect(compiled(query.clone()).expression).to.eq('SELECT * FROM `users` WHERE `id` IN (?,?)');
  });
});

describe('whereIn and whereNotIn refuse NaN as where() does', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  for (const list of [[NaN], [1, NaN], [1, 2, Number.NaN]]) {
    it(`whereIn([${list.join(', ')}]) throws`, () => {
      expect(() => sqb().select('*').from('users').whereIn('id', list)).to.throw(InvalidArgument, 'value cannot be NaN');
    });

    it(`whereNotIn([${list.join(', ')}]) throws`, () => {
      expect(() => sqb().select('*').from('users').whereNotIn('id', list)).to.throw(InvalidArgument, 'value cannot be NaN');
    });
  }

  it('an array value of where({ ... }) throws', () => {
    expect(() => sqb().select('*').from('users').where({ id: [1, NaN] })).to.throw(InvalidArgument, 'value cannot be NaN');
  });

  it('where() keeps refusing NaN with the same error', () => {
    expect(() => sqb().select('*').from('users').where('id', NaN)).to.throw(InvalidArgument, 'value cannot be NaN');
    expect(() => sqb().select('*').from('users').where('id', '=', NaN)).to.throw(InvalidArgument, 'value cannot be NaN');
  });

  it('a list of numbers compiles as before', () => {
    const result = compiled(sqb().select('*').from('users').whereIn('id', [1, 2, 3]));

    expect(result.expression).to.eq('SELECT * FROM `users` WHERE `id` IN (?,?,?)');
    expect(result.bindings).to.deep.eq([1, 2, 3]);
  });

  it('a NOT IN list of text compiles as before', () => {
    const result = compiled(sqb().select('*').from('users').whereNotIn('name', ['a', 'b']));

    expect(result.expression).to.eq('SELECT * FROM `users` WHERE `name` NOT IN (?,?)');
    expect(result.bindings).to.deep.eq(['a', 'b']);
  });

  it('null and Infinity in a list are still bound as before', () => {
    const result = compiled(sqb().select('*').from('users').whereIn('id', [0, null, Infinity]));

    expect(result.expression).to.eq('SELECT * FROM `users` WHERE `id` IN (?,?,?)');
    expect(result.bindings).to.deep.eq([0, null, Infinity]);
  });
});

describe('whereNotIn refuses null and undefined, whereIn keeps them', () => {
  const refusal = 'whereNotIn() cannot exclude null or undefined; filter them out, or for NULL rows group it: where(function () { this.whereNotIn(column, list).orWhere(column, null); })';

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  for (const list of [[1, null], [1, undefined], [null]]) {
    const shown = list.map((v) => String(v)).join(', ');

    it(`whereNotIn([${shown}]) throws`, () => {
      expect(() => sqb().select('*').from('users').whereNotIn('id', list)).to.throw(InvalidArgument, refusal);
    });

    it(`where(column, 'not in', [${shown}]) throws`, () => {
      expect(() => sqb().select('*').from('users').where('id', 'not in', list)).to.throw(InvalidArgument, refusal);
    });
  }

  it('whereIn([1, null]) and whereIn([1, undefined]) compile as before', () => {
    const withNull = compiled(sqb().select('*').from('users').whereIn('id', [1, null]));
    expect(withNull.expression).to.eq('SELECT * FROM `users` WHERE `id` IN (?,?)');
    expect(withNull.bindings).to.deep.eq([1, null]);

    expect(compiled(sqb().select('*').from('users').whereIn('id', [1, undefined])).expression).to.eq('SELECT * FROM `users` WHERE `id` IN (?,?)');
  });

  it('a NOT IN list of 0, false and an empty string compiles as before', () => {
    const result = compiled(sqb().select('*').from('users').whereNotIn('id', [0, false, '']));

    expect(result.expression).to.eq('SELECT * FROM `users` WHERE `id` NOT IN (?,?,?)');
    // the sqlite dialect binds false as 0
    expect(result.bindings).to.deep.eq([0, 0, '']);
  });
});

describe('whereIn and whereNotIn check the column only against a table that was found', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  // FakeSqliteDriver reports every table missing, so the model has no column list read from its table.
  it('a model whose table was not found takes any column, as relation loading needs for an undeclared foreign key', () => {
    expect(compiled(GapInJson.query().whereIn('Bogus' as never, [1])).expression).to.contain('`Bogus` IN (?)');
    expect(compiled(GapInJson.query().whereNotIn('Data', [{ a: 1 }])).expression).to.contain('`Data` NOT IN (?)');
  });

  it('where() keeps refusing an unknown column of the same model', () => {
    expect(() => GapInJson.query().where('Bogus' as never, 1)).to.throw(InvalidArgument, 'column Bogus not exists in model GapInJson');
  });

  it('a builder without a model takes any column', () => {
    expect(compiled(sqb().select('*').from('users').whereIn('Bogus', [1])).expression).to.eq('SELECT * FROM `users` WHERE `Bogus` IN (?)');
  });
});
