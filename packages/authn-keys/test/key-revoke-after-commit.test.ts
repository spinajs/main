import 'mocha';
import assert from 'node:assert/strict';
import { AuthnAudit } from '@spinajs/authn/audit';
import { credentialTag } from '@spinajs/authn/contracts';
import type { IdentityRef, KeyOwner, KeyRecord } from '@spinajs/authn/contracts';
import { FakeBackoffThrottle, FakeClock, MemorySecretStore, RecordingEventListener, generateKeyPair, throttleParams } from '@spinajs/authn-testing';
import { FakeTransport, FakeWire, ProcessBus } from '@spinajs/message-bus/testing';
import { modelDriver } from '@spinajs/orm';

import { thumbprint } from '../src/jwk/index.js';
import { AuthnKey } from '../src/models/index.js';
import { CachedKeyStore, DefaultKeyRegistry, MemoryKeyStore, OrmKeyStore } from '../src/registry/index.js';
import { bootSqlite, clearKeys } from './db.js';
import { keysOptionsFor } from './support/keys-options.js';

const AUD = 'https://keys.after-commit.test';
const SVC: KeyOwner & { type: 'service' } = { type: 'service', id: 'svc-commit' };
const ADMIN = { type: 'user', id: 'admin' };

/** A MemoryKeyStore with one open transaction: a revoke becomes visible, and after-commit callbacks run, at commit(). */
class OneTransactionKeyStore extends MemoryKeyStore {
  public open = false;
  private readonly staged: (() => Promise<unknown>)[] = [];
  private readonly callbacks: (() => void | Promise<void>)[] = [];

  async revoke(owner: IdentityRef, kid: string, at: Date): Promise<'revoked' | 'already' | 'none'> {
    if (!this.open) return super.revoke(owner, kid, at);
    const current = await this.get(kid);
    this.staged.push(() => super.revoke(owner, kid, at));
    return current === null ? 'none' : current.revokedAt ? 'already' : 'revoked';
  }

  afterCommit(cb: () => void | Promise<void>): Promise<void> {
    if (!this.open) return super.afterCommit(cb);
    this.callbacks.push(cb);
    return Promise.resolve();
  }

  async commit(): Promise<void> {
    this.open = false;
    for (const apply of this.staged.splice(0)) await apply();
    for (const cb of this.callbacks.splice(0)) await cb();
  }
}

describe('a key revoked inside a transaction', () => {
  it('is evicted from the key cache again after the commit, so a read before the commit does not stay cached', async () => {
    const inner = new OneTransactionKeyStore();
    const cache = new CachedKeyStore(inner, { ttlSeconds: 10, maxEntries: 100 });
    const kp = generateKeyPair('EdDSA');
    const key = { alg: 'EdDSA', jwk: kp.publicJwk, kid: 'k-commit', owner: SVC, thumbprint: thumbprint(kp.publicJwk), createdAt: new Date() } as KeyRecord;
    await cache.insert(key);
    await cache.get(key.kid);

    inner.open = true;
    const at = new Date();
    assert.strictEqual(await cache.revoke(SVC, key.kid, at), 'revoked');
    assert.strictEqual((await cache.get(key.kid))?.revokedAt, undefined, 'before the commit the store answers the old row, and the cache keeps it');
    await inner.commit();

    assert.strictEqual((await cache.get(key.kid))?.revokedAt?.getTime(), at.getTime());
  });

  describe('through the registry on the ORM store', () => {
    beforeEach(async () => {
      await bootSqlite();
      await clearKeys();
    });

    it('publishes the revoke after the commit, and nothing for one rolled back', async () => {
      const clock = new FakeClock();
      const bus = new ProcessBus(new FakeTransport(new FakeWire()));
      const registry = new DefaultKeyRegistry({
        store: new OrmKeyStore(),
        secrets: new MemorySecretStore(),
        throttle: new FakeBackoffThrottle(throttleParams()),
        audit: AuthnAudit.over([new RecordingEventListener()]),
        options: keysOptionsFor({ assertion: { audience: AUD }, cache: { ttlSeconds: 10, maxEntries: 100 } }),
        bus,
      });
      const register = async (): Promise<KeyRecord> => {
        const r = await registry.register({ owner: SVC, actor: ADMIN, jwk: generateKeyPair('EdDSA').publicJwk }, clock.ctx());
        assert.ok(r.ok, 'the key is registered');
        return r.key;
      };
      const committed = await register();
      const rolledBack = await register();
      const driver = modelDriver(AuthnKey);
      const seen: { tags: readonly string[]; inTransaction: boolean }[] = [];
      bus.subscribe(({ tags }) => seen.push({ tags, inTransaction: driver.Transactions.Current !== undefined }), () => undefined);

      await driver.transaction(async () => {
        assert.strictEqual(await registry.revoke(SVC, committed.kid, clock.ctx()), true);
      });
      assert.deepStrictEqual(seen, [{ tags: [credentialTag('key', committed.kid)], inTransaction: false }]);
      assert.ok((await registry.byId(committed.kid))?.revokedAt, 'the committed revoke is served');

      await assert.rejects(
        driver.transaction(async () => {
          await registry.revoke(SVC, rolledBack.kid, clock.ctx());
          throw new Error('roll back');
        }),
        /roll back/,
      );
      assert.strictEqual(seen.length, 1, 'a rolled-back revoke publishes nothing');
      assert.strictEqual((await registry.byId(rolledBack.kid))?.revokedAt, undefined, 'the key whose revoke rolled back is still valid');
    });

    it('publishes a revoke from a released savepoint after the commit, and nothing for one whose savepoint rolled back', async () => {
      const clock = new FakeClock();
      const bus = new ProcessBus(new FakeTransport(new FakeWire()));
      const registry = new DefaultKeyRegistry({
        store: new OrmKeyStore(),
        secrets: new MemorySecretStore(),
        throttle: new FakeBackoffThrottle(throttleParams()),
        audit: AuthnAudit.over([new RecordingEventListener()]),
        options: keysOptionsFor({ assertion: { audience: AUD }, cache: { ttlSeconds: 10, maxEntries: 100 } }),
        bus,
      });
      const register = async (): Promise<KeyRecord> => {
        const r = await registry.register({ owner: SVC, actor: ADMIN, jwk: generateKeyPair('EdDSA').publicJwk }, clock.ctx());
        assert.ok(r.ok, 'the key is registered');
        return r.key;
      };
      const released = await register();
      const rolledBack = await register();
      const driver = modelDriver(AuthnKey);
      const seen: { tags: readonly string[]; inTransaction: boolean }[] = [];
      bus.subscribe(({ tags }) => seen.push({ tags, inTransaction: driver.Transactions.Current !== undefined }), () => undefined);

      await driver.transaction(async () => {
        await driver.transaction(async () => {
          assert.strictEqual(await registry.revoke(SVC, released.kid, clock.ctx()), true);
        });
        await assert.rejects(
          driver.transaction(async () => {
            await registry.revoke(SVC, rolledBack.kid, clock.ctx());
            throw new Error('savepoint rolls back');
          }),
          /savepoint rolls back/,
        );
        assert.deepStrictEqual(seen, [], 'nothing is published before the outermost commit');
      });

      assert.deepStrictEqual(seen, [{ tags: [credentialTag('key', released.kid)], inTransaction: false }]);
      assert.ok((await registry.byId(released.kid))?.revokedAt, 'the released savepoint committed its revoke');
      assert.strictEqual((await registry.byId(rolledBack.kid))?.revokedAt, undefined, 'the rolled-back savepoint left the key valid');
    });
  });
});

/** A store whose revoke fails, and whose afterCommit throws as `OrmKeyStore`'s does when no Orm is booted. */
class FailingKeyStore extends MemoryKeyStore {
  async revoke(): Promise<'revoked' | 'already' | 'none'> {
    throw new Error('the store write failed');
  }

  afterCommit(): Promise<void> {
    return Promise.reject(new Error('no Orm: afterCommit cannot run'));
  }
}

describe('a key revoke whose store write fails', () => {
  it("gives the caller the store's own error and publishes nothing", async () => {
    const clock = new FakeClock();
    const bus = new ProcessBus(new FakeTransport(new FakeWire()));
    const registry = new DefaultKeyRegistry({
      store: new FailingKeyStore(),
      secrets: new MemorySecretStore(),
      throttle: new FakeBackoffThrottle(throttleParams()),
      audit: AuthnAudit.over([new RecordingEventListener()]),
      options: keysOptionsFor({ assertion: { audience: AUD }, cache: { ttlSeconds: 10, maxEntries: 100 } }),
      bus,
    });
    const r = await registry.register({ owner: SVC, actor: ADMIN, jwk: generateKeyPair('EdDSA').publicJwk }, clock.ctx());
    assert.ok(r.ok, 'the key is registered');
    const seen: string[] = [];
    bus.subscribe(({ tags }) => seen.push(...tags), () => undefined);

    await assert.rejects(registry.revoke(SVC, r.key.kid, clock.ctx()), /the store write failed/);
    assert.deepStrictEqual(seen, []);
  });
});

describe('a key registered inside a transaction', () => {
  beforeEach(async () => {
    await bootSqlite();
    await clearKeys();
  });

  function world() {
    const clock = new FakeClock();
    const registry = new DefaultKeyRegistry({
      store: new OrmKeyStore(),
      secrets: new MemorySecretStore(),
      throttle: new FakeBackoffThrottle(throttleParams()),
      audit: AuthnAudit.over([new RecordingEventListener()]),
      options: keysOptionsFor({ assertion: { audience: AUD }, cache: { ttlSeconds: 10, maxEntries: 100 } }),
    });
    const register = (kid: string) => registry.register({ owner: SVC, actor: ADMIN, jwk: generateKeyPair('EdDSA').publicJwk, kid }, clock.ctx());
    return { registry, register, driver: modelDriver(AuthnKey) };
  }

  it('is unknown once the transaction has rolled back', async () => {
    const { registry, register, driver } = world();

    await assert.rejects(
      driver.transaction(async () => {
        assert.ok((await register('k-rolled-back')).ok, 'the key is registered');
        throw new Error('roll back');
      }),
      /roll back/,
    );

    assert.strictEqual(await registry.byId('k-rolled-back'), null);
  });

  it('is found once the transaction has committed, as register returned it', async () => {
    const { registry, register, driver } = world();

    const result = await driver.transaction(() => register('k-committed'));

    assert.ok(result.ok, 'the key is registered');
    assert.deepStrictEqual(await registry.byId('k-committed'), result.key);
  });
});
