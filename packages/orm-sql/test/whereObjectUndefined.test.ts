import 'mocha';
import { expect } from 'chai';
// Registers the concrete logger, as every suite in this package does.
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { InvalidArgument } from '@spinajs/exceptions';
import { DeleteQueryBuilder, ICompilerOutput, Orm, SelectQueryBuilder } from '@spinajs/orm';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function compiled(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput {
  return query.toDB() as ICompilerOutput;
}

function connection() {
  return DI.get(Orm)!.Connections.get('sqlite')!;
}

function sqb() {
  return connection().Container.resolve(SelectQueryBuilder, [connection()]);
}

function dqb() {
  return connection().Container.resolve(DeleteQueryBuilder, [connection()]);
}

const refused = /^where\(\) got an object whose every key is undefined \(OwnerId\); it would match every row/;

describe('where() with an object whose every key is undefined', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('throws instead of dropping the condition', () => {
    expect(() => sqb().select('*').from('orders').where({ OwnerId: undefined })).to.throw(InvalidArgument, refused);
    expect(() => sqb().select('*').from('orders').whereObject({ OwnerId: undefined })).to.throw(InvalidArgument, refused);
  });

  it('throws through orWhere() and andWhere() too', () => {
    expect(() => sqb().select('*').from('orders').where('Kind', 'x').orWhere({ OwnerId: undefined })).to.throw(InvalidArgument, refused);
    expect(() => sqb().select('*').from('orders').where('Kind', 'x').andWhere({ OwnerId: undefined })).to.throw(InvalidArgument, refused);
  });

  it('throws inside a group and in a whereAny() / whereAll() / whereNone() branch', () => {
    expect(() =>
      sqb()
        .select('*')
        .from('orders')
        .where(function () {
          this.where({ OwnerId: undefined });
        }),
    ).to.throw(InvalidArgument, refused);
    expect(() => sqb().select('*').from('orders').whereAny({ OwnerId: undefined }, { Kind: 'x' })).to.throw(InvalidArgument, refused);
    expect(() => sqb().select('*').from('orders').whereAll({ OwnerId: undefined }, { Kind: 'x' })).to.throw(InvalidArgument, refused);
    expect(() => sqb().select('*').from('orders').whereNone({ OwnerId: undefined })).to.throw(InvalidArgument, refused);
  });

  it('names every key when there are several', () => {
    expect(() => sqb().select('*').from('orders').orWhere({ OwnerId: undefined, Kind: undefined })).to.throw(InvalidArgument, /\(OwnerId, Kind\)/);
  });

  it('refuses a delete narrowed by it', () => {
    expect(() => dqb().from('orders').where({ OwnerId: undefined })).to.throw(InvalidArgument, refused);
  });

  it('skips an undefined key next to a defined one, as documented', () => {
    const result = compiled(sqb().select('*').from('orders').where({ OwnerId: undefined, Kind: 'x' }));

    expect(result.expression).to.eq('SELECT * FROM `orders` WHERE `Kind` = ?');
    expect(result.bindings).to.deep.eq(['x']);
  });

  it('keeps an empty object as no condition, and null as IS NULL', () => {
    expect(compiled(sqb().select('*').from('orders').where({})).expression).to.eq('SELECT * FROM `orders`');
    expect(compiled(sqb().select('*').from('orders').where({ OwnerId: null })).expression).to.eq('SELECT * FROM `orders` WHERE `OwnerId` IS NULL');
  });
});
