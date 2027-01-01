import { runRecoveryCodeStoreConformance } from '@spinajs/authn-testing';
import { RecoveryCodeStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { InvalidArgument } from '@spinajs/exceptions';
import { QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';

import { createHash } from 'node:crypto';

import { AuthnRecoveryCode, DbRecoveryCodeStore } from '../src/index.js';
import { DB_KINDS, TestDb, bootDb, rawQuery } from './support/db.js';

const ALICE: IdentityRef = { type: 'user', id: '0b6a3c1e-8a55-4c41-9f0e-4b1d2a7c9e10' };

const sha256hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

for (const kind of DB_KINDS) {
  describe(`DbRecoveryCodeStore (${kind})`, function () {
    this.timeout(60000);

    let db: TestDb;

    before(async function () {
      db = await bootDb(this, kind, 'recovery_codes');
    });

    after(async () => {
      await db?.dispose();
    });

    const rows = async (): Promise<Record<string, unknown>[]> => (await rawQuery(db.driver, 'SELECT * FROM authn_recovery_code')) as Record<string, unknown>[];

    async function empty(): Promise<DbRecoveryCodeStore> {
      await rawQuery(db.driver, 'DELETE FROM authn_recovery_code', [], QueryContext.Delete);
      return new DbRecoveryCodeStore();
    }

    runRecoveryCodeStoreConformance(`recovery code store conformance (${kind})`, async () => Object.assign(await empty(), { dump: async () => JSON.stringify(await rows()) }), { timeoutMs: 30000 });

    it('SR-09 stores the SHA-256 of each code without its dashes', async () => {
      const store = await empty();
      const codes = await store.issue(ALICE, 10);
      const stored = await rows();
      expect(stored.map((r) => r.code_hash).sort()).to.deep.eq(codes.map((c) => sha256hex(c.replaceAll('-', ''))).sort());
      expect(stored.every((r) => r.identity === `user:${ALICE.id}` && r.used_at === null)).to.eq(true);
    });

    it('issue keeps the old set when the new one cannot be stored', async () => {
      const store = await empty();
      const [old] = await store.issue(ALICE, 10);
      const lost = new Error('connection lost');
      const fail = () => {
        throw lost;
      };
      // Put back as it was: the Orm installs `insert` on the model itself.
      const insert = Object.getOwnPropertyDescriptor(AuthnRecoveryCode, 'insert')!;
      Object.defineProperty(AuthnRecoveryCode, 'insert', { value: fail, configurable: true });
      try {
        expect(await rejection(store.issue(ALICE, 1))).to.eq(lost);
      } finally {
        Object.defineProperty(AuthnRecoveryCode, 'insert', insert);
      }
      expect(await rows()).to.have.length(10);
      expect(await store.redeem(ALICE, old)).to.eq(true);
    });

    it('refuses an identity that does not fit the column, never cutting it', async () => {
      const store = await empty();
      const longId: IdentityRef = { type: 'user', id: 'x'.repeat(96) };
      for (const call of [() => store.issue(longId, 1), () => store.redeem(longId, 'AAAQ-EAYE-AUDA-OCAJ'), () => store.remove(longId)]) {
        expect(await rejection(call())).to.be.instanceOf(InvalidArgument);
      }
      expect(await rows()).to.deep.eq([]);
    });

    it('is the RecoveryCodeStore that DI resolves', async () => {
      expect(await db.container.resolve(RecoveryCodeStore)).to.be.instanceOf(DbRecoveryCodeStore);
    });
  });
}
