import assert from 'node:assert/strict';
import type { IdentityRef, RecoveryCodeStore } from '@spinajs/authn/contracts';
import { burst } from '../helpers/concurrency.js';
import { conformanceSuite } from './run.js';
import type { ConformanceOptions } from './run.js';

/** A `RecoveryCodeStore` and what the cases need of it besides the contract. */
export interface RecoveryCodeStorePort extends RecoveryCodeStore {
  /** Everything the store holds for the identity as one text, for the check that reads storage. */
  dump?(id: IdentityRef): Promise<string>;
  dispose?(): Promise<void>;
}

const ALICE: IdentityRef = { type: 'user', id: '00000000-0000-4000-8000-000000000001' };
const BOB: IdentityRef = { type: 'user', id: '00000000-0000-4000-8000-000000000002' };

/** Each case gets a store from `make` that holds no codes. */
export function runRecoveryCodeStoreConformance(name: string, make: () => Promise<RecoveryCodeStorePort>, opts: ConformanceOptions = {}): void {
  conformanceSuite(name, make, opts, true, (kase) => {
    kase('issue returns the asked number of distinct codes, each good once', async (store) => {
      const codes = await store.issue(ALICE, 3);
      assert.strictEqual(new Set(codes).size, 3);
      for (const code of codes) {
        assert.strictEqual(await store.redeem(ALICE, code), true);
        assert.strictEqual(await store.redeem(ALICE, code), false, 'the same code again');
      }
    });

    kase('a code works for its own identity only', async (store) => {
      const [code] = await store.issue(ALICE, 1);
      await store.issue(BOB, 1);
      assert.strictEqual(await store.redeem(BOB, code), false);
      assert.strictEqual(await store.redeem({ type: 'service', id: ALICE.id }, code), false, 'the type is part of the identity');
      assert.strictEqual(await store.redeem(ALICE, code), true);
    });

    kase('of 10 parallel redeems of one code exactly one wins', async (store) => {
      const [code, other] = await store.issue(ALICE, 2);
      const results = await burst(10, () => store.redeem(ALICE, code));
      assert.strictEqual(results.rejected().length, 0);
      assert.strictEqual(results.count((won) => won), 1);
      assert.strictEqual(await store.redeem(ALICE, other), true, 'the other code stays good');
    });

    kase('issue voids the old set, used or not', async (store) => {
      const [used, unused] = await store.issue(ALICE, 2);
      assert.strictEqual(await store.redeem(ALICE, used), true);
      const [fresh] = await store.issue(ALICE, 1);
      assert.strictEqual(await store.redeem(ALICE, used), false);
      assert.strictEqual(await store.redeem(ALICE, unused), false);
      assert.strictEqual(await store.redeem(ALICE, fresh), true);
    });

    kase('remove and a set of no codes leave none, and keep those of another identity', async (store) => {
      const [removed] = await store.issue(ALICE, 1);
      const [kept] = await store.issue(BOB, 1);
      await store.remove(ALICE);
      assert.strictEqual(await store.redeem(ALICE, removed), false);
      assert.strictEqual(await store.redeem(BOB, kept), true);

      const [emptied] = await store.issue(ALICE, 1);
      assert.deepStrictEqual(await store.issue(ALICE, 0), []);
      assert.strictEqual(await store.redeem(ALICE, emptied), false);
    });

    kase('the stored data never holds a raw code', async (store) => {
      if (!store.dump) {
        return;
      }
      const codes = await store.issue(ALICE, 3);
      await store.redeem(ALICE, codes[0]);
      const stored = await store.dump(ALICE);
      assert.ok(stored.length > 0, 'dump is empty, so this check proves nothing');
      for (const code of codes) {
        assert.ok(!stored.includes(code) && !stored.includes(code.replaceAll('-', '')), 'the storage holds ' + code);
      }
    });
  });
}
