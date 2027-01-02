import { InvalidArgument } from '@spinajs/exceptions';
import { QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';

import { DbNonceStore } from '../src/index.js';
import { DB_KINDS, TestDb, bootDb, rawQuery } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const T0 = new Date('2026-06-01T10:00:00.000Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

for (const kind of DB_KINDS) {
  describe(`DbNonceStore store (${kind})`, function () {
    this.timeout(60000);

    let db: TestDb;

    before(async function () {
      db = await bootDb(this, kind, 'nonce_store');
    });

    after(async () => {
      await db?.dispose();
    });

    beforeEach(async () => {
      await rawQuery(db.driver, 'DELETE FROM authn_nonce', [], QueryContext.Delete);
    });

    it('refuses an empty key and a date that is no date', async () => {
      const store = new DbNonceStore();
      await expect(store.claim('', at(60), at(0))).to.be.rejectedWith(InvalidArgument);
      await expect(store.claim('x', new Date(NaN), at(0))).to.be.rejectedWith(InvalidArgument);
      await expect(store.claim('x', at(60), 'now' as unknown as Date)).to.be.rejectedWith(InvalidArgument);
    });

    it('purges expired keys only', async () => {
      const store = new DbNonceStore();
      await store.claim('old', at(10), at(0));
      await store.claim('edge', at(20), at(0));
      await store.claim('live', at(60), at(0));

      expect(await store.purge(at(20))).to.eq(2);

      expect(((await rawQuery(db.driver, 'SELECT k FROM authn_nonce')) as { k: string }[]).map((r) => r.k)).to.deep.eq(['live']);
    });

    it('purges now and then while claiming', async () => {
      const store = new DbNonceStore();
      for (let i = 0; i < 100; i++) {
        await store.claim(`n${i}`, at(1), at(i < 50 ? 0 : 100));
      }
      const left = ((await rawQuery(db.driver, 'SELECT k FROM authn_nonce')) as { k: string }[]).map((r) => r.k);
      expect(left.length).to.be.lessThan(100);
      expect(left).to.include('n99');
    });

    it('claims on the connection of the AuthnNonce model when DI builds it', async () => {
      const store = await db.container.resolve(DbNonceStore);
      expect(await store.claim('via-container', at(60), at(0))).to.eq(true);
      expect(await new DbNonceStore().claim('via-container', at(60), at(0))).to.eq(false);
    });
  });
}
