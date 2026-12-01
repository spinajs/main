import { DI } from '@spinajs/di';
import * as chai from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import { Connection, Model, ModelBase, Primary, RawQuery } from '@spinajs/orm';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

const expect = chai.expect;

// columns without a converter: a converter column refuses a RawQuery before the builder sees it
@Connection('sqlite')
@Model('raw_counter')
class RawCounter extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string | RawQuery;

  public Counter: number | RawQuery;
}

interface CounterRow {
  Id: number;
  Name: string;
  Counter: number;
}

describe('sqlite update with a RawQuery value', function () {
  this.timeout(20000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await db()
      .Connections.get('sqlite')!
      .schema()
      .createTable('raw_counter', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name');
        t.int('Counter');
      });
    await db().reloadTableInfo();
    await connection().insert().into('raw_counter').values({ Id: 1, Name: 'seed', Counter: 10 });
  });

  afterEach(() => DI.clearCache());

  const connection = () => db().Connections.get('sqlite')!;
  const stored = () => rows<CounterRow>('raw_counter');

  it('stores the result of the expression through the query builder', async () => {
    const update = connection()
      .update()
      .in('raw_counter')
      .update({ Counter: RawQuery.create('Counter + ? * ?', [2, 3]), Name: 'n' })
      .where('Id', 1);

    expect(update.toDB()).to.deep.eq({ expression: 'UPDATE `raw_counter` SET `Counter` = Counter + ? * ?,`Name` = ? WHERE `Id` = ?', bindings: [2, 3, 'n', 1] });
    await update;
    expect(await stored()).to.deep.eq([{ Id: 1, Name: 'n', Counter: 16 }]);
  });

  it('stores the result of an expression without bindings', async () => {
    await connection().update().in('raw_counter').update({ Name: RawQuery.create("lower('ABC')") }).where('Id', 1);

    expect(await stored()).to.deep.eq([{ Id: 1, Name: 'abc', Counter: 10 }]);
  });

  it('stores the result of the expression through the static Model.update()', async () => {
    await RawCounter.update({ Name: RawQuery.create('upper(?)', ['s']) }).where('Id', 1);

    expect(await stored()).to.deep.eq([{ Id: 1, Name: 'S', Counter: 10 }]);
  });

  it('stores the result of the expression through an instance update()', async () => {
    const counter = await RawCounter.where({ Id: 1 }).firstOrFail();
    counter.Counter = RawQuery.create('Counter + ?', [5]);

    await counter.update();

    expect(await stored()).to.deep.eq([{ Id: 1, Name: 'seed', Counter: 15 }]);
  });

  it('leaves the model clean after an instance update(): a second update() sends no statement', async () => {
    const counter = await RawCounter.where({ Id: 1 }).firstOrFail();
    counter.Counter = RawQuery.create('Counter + ?', [5]);
    await counter.update();
    const execute = sinon.spy(connection(), 'execute');
    try {
      await counter.update();
    } finally {
      execute.restore();
    }

    expect(await stored()).to.deep.eq([{ Id: 1, Name: 'seed', Counter: 15 }]);
    expect(execute.callCount).to.equal(0);
    expect(counter.Counter).to.equal(undefined);
    expect(counter.IsDirty).to.equal(false);
  });

  it('leaves the model clean after save(): a second save() writes nothing', async () => {
    const counter = await RawCounter.where({ Id: 1 }).firstOrFail();
    counter.Counter = RawQuery.create('Counter + ?', [5]);
    await counter.save();
    await counter.save();

    expect(await stored()).to.deep.eq([{ Id: 1, Name: 'seed', Counter: 15 }]);
    expect(counter.Counter).to.equal(undefined);
    expect(counter.IsDirty).to.equal(false);
  });

  it('writes a new RawQuery assigned after the first write', async () => {
    const counter = await RawCounter.where({ Id: 1 }).firstOrFail();
    counter.Counter = RawQuery.create('Counter + ?', [5]);
    await counter.update();
    counter.Counter = RawQuery.create('Counter + ?', [1]);
    await counter.update();

    expect(await stored()).to.deep.eq([{ Id: 1, Name: 'seed', Counter: 16 }]);
  });
});
