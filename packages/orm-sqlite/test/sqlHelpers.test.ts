/* eslint-disable prettier/prettier */
import { DI } from '@spinajs/di';
import { ResourceDuplicated } from '@spinajs/exceptions';
import { OrmDriver, OrmException, rowsAffected, sql, toRawQuery } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

const expect = chai.expect;

const driver = (): OrmDriver => db().Connections.get('sqlite')!;

describe('sql helpers on sqlite', function () {
  this.timeout(10000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await driver().schema().raw('CREATE TABLE helper_item (type TEXT NOT NULL, id TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (type, id))');
  });

  afterEach(() => DI.clearCache());

  it('rejects a duplicate key with ResourceDuplicated, other constraint failures with OrmException', async () => {
    await driver().insert().into('helper_item').values([{ type: 'a', id: '1', n: 1 }]);
    const fail = async (row: object) => driver().insert().into('helper_item').values(row).then(() => undefined, (err: unknown) => err);

    expect(await fail({ type: 'a', id: '1', n: 2 })).to.be.instanceOf(ResourceDuplicated);
    const notNull = await fail({ type: 'a', id: '2', n: null });
    expect(notNull).to.be.instanceOf(OrmException).and.not.instanceOf(ResourceDuplicated);
  });

  it('counts updated rows', async () => {
    await driver().insert().into('helper_item').values([{ type: 'a', id: '1', n: 1 }]);
    expect(rowsAffected(await driver().update().in('helper_item').update({ n: 5 }).where('id', '1'))).to.equal(1);
    expect(rowsAffected(await driver().update().in('helper_item').update({ n: 5 }).where('id', 'missing'))).to.equal(0);
  });

  it('runs a fragment as a raw where', async () => {
    await driver().insert().into('helper_item').values([
      { type: 'a', id: '1', n: 1 },
      { type: 'b', id: '1', n: 2 },
    ]);
    const where = sql.or([sql`type = ${'b'}`, sql`n IN (${[7, 8]})`]);
    const rows = (await driver().select().from('helper_item').where(toRawQuery(where)).asRaw<any[]>()) as { n: number }[];
    expect(rows.map((r) => r.n)).to.deep.equal([2]);
  });
});
