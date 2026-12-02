import { DI } from '@spinajs/di';
import * as chai from 'chai';
import 'mocha';
import { RawQuery } from '@spinajs/orm';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

const expect = chai.expect;

interface TagRow {
  Id: number;
  Name: string;
}

describe('sqlite insert with a RawQuery value', function () {
  this.timeout(20000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
  });

  afterEach(() => DI.clearCache());

  const connection = () => db().Connections.get('sqlite')!;
  const names = async () => (await rows<TagRow>('uow_tag')).map((r) => r.Name);

  it('stores the result of the expression, its value bound in place', async () => {
    const insert = connection().insert().into('uow_tag').values({ Id: RawQuery.create('? + 40', [2]), Name: 'n' });

    expect(insert.toDB()).to.deep.eq({ expression: 'INSERT INTO `uow_tag` (`Id`,`Name`) VALUES (? + 40,?)', bindings: [2, 'n'] });
    await insert;
    expect(await rows<TagRow>('uow_tag')).to.deep.eq([{ Id: 42, Name: 'n' }]);
  });

  it('stores the result of an expression without bindings', async () => {
    await connection().insert().into('uow_tag').values({ Name: RawQuery.create("lower('ABC')") });

    expect(await names()).to.deep.eq(['abc']);
  });

  it('stores a raw value of a later row next to the plain value of an earlier one', async () => {
    const insert = connection().insert().into('uow_tag').values([{ Name: 'a' }, { Name: RawQuery.create('upper(?)', ['b']) }]);

    expect(insert.toDB()).to.deep.eq({ expression: 'INSERT INTO `uow_tag` (`Name`) VALUES (?),(upper(?))', bindings: ['a', 'b'] });
    await insert;
    expect(await names()).to.deep.eq(['a', 'B']);
  });

  it('updates the conflicting row with the result of the expression', async () => {
    await connection().insert().into('uow_tag').values({ Id: 1, Name: 'seed' });
    const upsert = connection().insert().into('uow_tag').values({ Id: 1, Name: RawQuery.create('upper(?)', ['z']) });
    upsert.onDuplicate('Id').update(['Name']);

    await upsert;
    expect(await rows<TagRow>('uow_tag')).to.deep.eq([{ Id: 1, Name: 'Z' }]);
  });

  it('stores the result of the expression through an insert or ignore', async () => {
    await connection().insert().into('uow_tag').values({ Name: RawQuery.create('upper(?)', ['w']) }).orIgnore();

    expect(await names()).to.deep.eq(['W']);
  });

  it('control: an insert without a raw value compiles as before', () => {
    expect(connection().insert().into('uow_tag').values([{ Name: 'a' }, { Name: null }]).toDB()).to.deep.eq({ expression: 'INSERT INTO `uow_tag` (`Name`) VALUES (?),(NULL)', bindings: ['a'] });
  });
});
