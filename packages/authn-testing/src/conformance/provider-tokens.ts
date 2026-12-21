import assert from 'node:assert/strict';
import type { IdentityRef, ProviderTokenStore, ProviderTokenWrite } from '@spinajs/authn/contracts';
import { burst } from '../helpers/concurrency.js';
import { conformanceSuite } from './run.js';
import type { ConformanceOptions } from './run.js';

const ALICE: IdentityRef = { type: 'user', id: '0b6a3c1e-8a55-4c41-9f0e-4b1d2a7c9e10' };
const BOB: IdentityRef = { type: 'user', id: '5e0d7f3a-2b44-4d8e-a1c9-6f2e8b3d0c21' };
const EXP = new Date('2026-12-19T11:00:00.000Z');

const write = (over: Partial<ProviderTokenWrite> = {}): ProviderTokenWrite => ({
  identity: ALICE,
  provider: 'corp',
  subject: 'tid-1:oid-1',
  accessToken: 'eyJ.access.' + 'a'.repeat(1800),
  accessTokenExpiresAt: EXP,
  refreshToken: '0.AXoA.' + 'r'.repeat(1400),
  scopes: ['files.readwrite', 'mail.send'],
  ...over,
});

/** Each case gets an empty store from `make`. */
export function runProviderTokenStoreConformance(name: string, make: () => Promise<ProviderTokenStore>, opts: ConformanceOptions = {}): void {
  conformanceSuite(name, make, opts, false, (kase) => {
    kase('save then get returns both tokens, expiry, scopes, subject and the saved version', async (store) => {
      const saved = await store.save(write());
      const got = await store.get(ALICE, 'corp');
      assert.ok(got);
      assert.strictEqual(got.accessToken, write().accessToken);
      assert.strictEqual(got.refreshToken, write().refreshToken);
      assert.strictEqual(got.accessTokenExpiresAt?.getTime(), EXP.getTime());
      assert.deepStrictEqual([...got.scopes], ['files.readwrite', 'mail.send']);
      assert.strictEqual(got.subject, 'tid-1:oid-1');
      assert.strictEqual(got.revokedAt, null);
      assert.ok(got.updatedAt instanceof Date);
      assert.strictEqual(saved.version, got.version);
    });

    kase('null tokens and an empty scope list round-trip', async (store) => {
      await store.save(write({ accessToken: null, accessTokenExpiresAt: null, refreshToken: null, scopes: [] }));
      const got = await store.get(ALICE, 'corp');
      assert.strictEqual(got?.accessToken, null);
      assert.strictEqual(got?.refreshToken, null);
      assert.deepStrictEqual([...(got?.scopes ?? ['x'])], []);
    });

    kase('rows are keyed by identity and provider', async (store) => {
      await store.save(write());
      await store.save(write({ provider: 'google', subject: 'g-1' }));
      await store.save(write({ identity: BOB, subject: 'tid-1:oid-2' }));
      assert.strictEqual((await store.get(ALICE, 'google'))?.subject, 'g-1');
      assert.strictEqual((await store.get(BOB, 'corp'))?.subject, 'tid-1:oid-2');
      assert.strictEqual(await store.get(BOB, 'google'), null);
    });

    kase('save replaces the row, raises the version and clears a revocation', async (store) => {
      const first = await store.save(write());
      const firstRead = await store.get(ALICE, 'corp');
      assert.ok(firstRead);
      assert.strictEqual(await store.markRevoked(ALICE, 'corp', 'invalid_grant', first.version), true);
      const second = await store.save(write({ refreshToken: 'rotated' }));
      assert.ok(second.version > first.version);
      const got = await store.get(ALICE, 'corp');
      assert.ok(got);
      assert.ok(got.updatedAt.getTime() >= firstRead.updatedAt.getTime());
      assert.strictEqual(got.refreshToken, 'rotated');
      assert.strictEqual(got.revokedAt, null);
      assert.strictEqual(got.revokedReason, null);
    });

    kase('saveIf writes only while the version matches', async (store) => {
      const v1 = await store.save(write());
      const v2 = await store.saveIf(write({ refreshToken: 'r2' }), v1.version);
      assert.ok(v2);
      assert.ok(v2.version > v1.version);
      assert.strictEqual(await store.saveIf(write({ refreshToken: 'r3' }), v1.version), null);
      const got = await store.get(ALICE, 'corp');
      assert.strictEqual(got?.refreshToken, 'r2');
      assert.strictEqual(got?.version, v2.version);
    });

    kase('saveIf on a removed row is null and creates nothing', async (store) => {
      const v1 = await store.save(write());
      await store.remove(ALICE, 'corp');
      assert.strictEqual(await store.saveIf(write(), v1.version), null);
      assert.strictEqual(await store.get(ALICE, 'corp'), null);
    });

    kase('a version read before remove matches no conditional write on the row a later save creates', async (store) => {
      const stale = (await store.save(write())).version;
      await store.remove(ALICE, 'corp');
      const fresh = await store.save(write({ accessToken: 'fresh-access', refreshToken: 'fresh-refresh' }));
      assert.strictEqual(await store.saveIf(write({ refreshToken: 'stale-refresh' }), stale), null);
      assert.strictEqual(await store.markRevoked(ALICE, 'corp', 'invalid_grant', stale), false);
      assert.strictEqual(await store.dropAccessToken(ALICE, 'corp', stale), false);
      const got = await store.get(ALICE, 'corp');
      assert.strictEqual(got?.accessToken, 'fresh-access');
      assert.strictEqual(got?.refreshToken, 'fresh-refresh');
      assert.strictEqual(got?.revokedAt, null);
      assert.strictEqual(got?.version, fresh.version);
    });

    kase('of 10 parallel saveIf calls on one version exactly one wins', async (store) => {
      const v1 = await store.save(write());
      const results = await burst(10, (i) => store.saveIf(write({ refreshToken: `r-${i}` }), v1.version));
      assert.strictEqual(results.rejected().length, 0);
      assert.strictEqual(results.count((r) => r !== null), 1);
    });

    kase('markRevoked drops both tokens and keeps the reason', async (store) => {
      const v1 = await store.save(write());
      assert.strictEqual(await store.markRevoked(ALICE, 'corp', 'invalid_grant', v1.version), true);
      const got = await store.get(ALICE, 'corp');
      assert.ok(got?.revokedAt instanceof Date);
      assert.strictEqual(got?.revokedReason, 'invalid_grant');
      assert.strictEqual(got?.accessToken, null);
      assert.strictEqual(got?.refreshToken, null);
      assert.ok(got.version > v1.version);
    });

    kase('markRevoked on a version another writer replaced changes nothing', async (store) => {
      const v1 = await store.save(write());
      const v2 = await store.save(write({ refreshToken: 'newer' }));
      assert.strictEqual(await store.markRevoked(ALICE, 'corp', 'invalid_grant', v1.version), false);
      const got = await store.get(ALICE, 'corp');
      assert.strictEqual(got?.refreshToken, 'newer');
      assert.strictEqual(got?.revokedAt, null);
      assert.strictEqual(got?.version, v2.version);
    });

    kase('markRevoked on a missing row is false', async (store) => {
      assert.strictEqual(await store.markRevoked(ALICE, 'corp', 'invalid_grant', 1), false);
      assert.strictEqual(await store.get(ALICE, 'corp'), null);
    });

    kase('dropAccessToken drops the access token and its expiry and keeps the rest', async (store) => {
      const v1 = await store.save(write());
      assert.strictEqual(await store.dropAccessToken(ALICE, 'corp', v1.version), true);
      const got = await store.get(ALICE, 'corp');
      assert.strictEqual(got?.accessToken, null);
      assert.strictEqual(got?.accessTokenExpiresAt, null);
      assert.strictEqual(got?.refreshToken, write().refreshToken);
      assert.deepStrictEqual([...(got?.scopes ?? [])], ['files.readwrite', 'mail.send']);
      assert.strictEqual(got?.revokedAt, null);
      assert.ok(got.version > v1.version);
    });

    kase('dropAccessToken on a version another writer replaced changes nothing', async (store) => {
      const v1 = await store.save(write());
      const v2 = await store.save(write({ accessToken: 'newer-access' }));
      assert.strictEqual(await store.dropAccessToken(ALICE, 'corp', v1.version), false);
      const got = await store.get(ALICE, 'corp');
      assert.strictEqual(got?.accessToken, 'newer-access');
      assert.strictEqual(got?.version, v2.version);
    });

    kase('dropAccessToken on a missing row is false', async (store) => {
      assert.strictEqual(await store.dropAccessToken(ALICE, 'corp', 1), false);
      assert.strictEqual(await store.get(ALICE, 'corp'), null);
    });

    kase('remove with a provider removes that row; without one, every row of the identity', async (store) => {
      await store.save(write());
      await store.save(write({ provider: 'google', subject: 'g-1' }));
      await store.save(write({ identity: BOB, subject: 'tid-1:oid-2' }));
      assert.strictEqual(await store.remove(ALICE, 'corp'), 1);
      assert.strictEqual(await store.remove(ALICE), 1);
      assert.strictEqual(await store.remove(ALICE), 0);
      assert.ok(await store.get(BOB, 'corp'));
    });
  });
}
