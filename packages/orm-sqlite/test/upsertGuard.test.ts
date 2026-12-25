import { DI } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';
import { QueryContext, RawQuery } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

const expect = chai.expect;

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

const upsert = (values: Record<string, unknown> | Array<Record<string, unknown>>, update: Array<string | RawQuery>, guard?: string, alias?: string) => {
  const insert = connection().insert().into('ug_line').values(values);
  if (alias !== undefined) insert.setAlias(alias);
  const duplicate = insert.onDuplicate('Id').update(update);
  if (guard !== undefined) duplicate.whenSame(guard);
  return insert;
};

describe('sqlite upsert guarded by whenSame()', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await connection().executeOnDb('CREATE TABLE ug_line (Id INTEGER PRIMARY KEY, sku TEXT NOT NULL, owner TEXT NOT NULL)', [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await connection().executeOnDb('DELETE FROM ug_line', [], QueryContext.Delete);
    await connection().executeOnDb("INSERT INTO ug_line VALUES (1, 'x', 'a'), (2, 'y', 'b')", [], QueryContext.Insert);
  });

  after(() => {
    DI.clearCache();
  });

  it('updates each column through CASE on the stored guard, and never assigns the guard column', () => {
    expect(upsert({ Id: 1, sku: 's', owner: 'a' }, ['sku', 'owner'], 'owner').toDB()).to.deep.eq({
      expression: 'INSERT INTO `ug_line` (`Id`,`sku`,`owner`) VALUES (?,?,?) ON CONFLICT (`Id`) DO UPDATE SET `sku` = CASE WHEN `ug_line`.`owner` = EXCLUDED.`owner` THEN EXCLUDED.`sku` ELSE `ug_line`.`sku` END RETURNING *',
      bindings: [1, 's', 'a'],
    });
  });

  it('names the table by its alias', () => {
    expect(upsert({ Id: 1, sku: 's', owner: 'a' }, ['sku'], 'owner', 'l').toDB().expression).to.contain('`sku` = CASE WHEN `l`.`owner` = EXCLUDED.`owner` THEN EXCLUDED.`sku` ELSE `l`.`sku` END');
  });

  it('without whenSame() compiles as before', () => {
    expect(upsert({ Id: 1, sku: 's', owner: 'a' }, ['sku', 'owner']).toDB().expression).to.eq(
      'INSERT INTO `ug_line` (`Id`,`sku`,`owner`) VALUES (?,?,?) ON CONFLICT (`Id`) DO UPDATE SET `sku` = EXCLUDED.`sku`,`owner` = EXCLUDED.`owner` RETURNING *',
    );
  });

  it('refuses a raw expression in the update list', () => {
    expect(() => upsert({ Id: 1, sku: 's', owner: 'a' }, [RawQuery.create('x = 1')], 'owner').toDB()).to.throw(NotSupported);
  });

  it('refuses a guard column the insert does not write', () => {
    expect(() => upsert({ Id: 1, sku: 's', owner: 'a' }, ['sku'], 'missing').toDB())
      .to.throw(InvalidArgument)
      .with.property('message')
      .that.contains('missing');
  });

  it('declares that its upsert honours the guard', () => {
    expect(connection().supportedFeatures().upsertGuard).to.eq(true);
  });

  it('leaves a row of another owner as it is, still returns it, and updates a row of the same owner', async () => {
    const other = await upsert({ Id: 2, sku: 'taken', owner: 'a' }, ['sku', 'owner'], 'owner');
    await upsert({ Id: 1, sku: 'mine', owner: 'a' }, ['sku', 'owner'], 'owner');

    expect(other).to.deep.eq([{ Id: 2, sku: 'y', owner: 'b' }]);
    expect(await rows('ug_line')).to.deep.eq([
      { Id: 1, sku: 'mine', owner: 'a' },
      { Id: 2, sku: 'y', owner: 'b' },
    ]);
  });

  it('judges each row of one statement on its own', async () => {
    await upsert(
      [
        { Id: 1, sku: 'one', owner: 'b' },
        { Id: 2, sku: 'two', owner: 'b' },
      ],
      ['sku', 'owner'],
      'owner',
    );

    expect(await rows('ug_line')).to.deep.eq([
      { Id: 1, sku: 'x', owner: 'a' },
      { Id: 2, sku: 'two', owner: 'b' },
    ]);
  });
});
