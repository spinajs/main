import assert from 'node:assert/strict';
import 'mocha';
import { sha256 } from '@spinajs/util/crypto';
import { MemorySecretStore } from '../../src/fakes/index.js';

const A = { type: 'user', id: 'a' };

// The rules of a secret store are A11/store, which conformance-stores.test.ts runs on this store.
describe('MemorySecretStore', () => {
  let store: MemorySecretStore;
  beforeEach(() => {
    store = new MemorySecretStore();
  });

  it('rejects wrong secrets', async () => {
    await store.issue(A, 'reset', 60);
    assert.equal(await store.redeem(A, 'reset', 'nope'), false);
    assert.equal(await store.redeem(A, 'reset', ''), false);
  });

  it('issues the value it is given instead of a random secret, and redeems that value once', async () => {
    const raw = await store.issue(A, 'email-code', 60, '123456');
    assert.equal(raw, '123456');
    assert.equal(store.rows()[0].hash, sha256('123456'));
    assert.equal(await store.redeem(A, 'email-code', '654321'), false);
    assert.equal(await store.redeem(A, 'email-code', '123456'), true);
    assert.equal(await store.redeem(A, 'email-code', '123456'), false);
  });

  it('seedHash plants a row that a matching raw secret redeems', async () => {
    store.seedHash(A, 'invite', sha256('planted'), new Date(Date.now() + 1000), new Date());
    assert.equal(store.rows().length, 1);
    assert.equal(await store.redeem(A, 'invite', 'planted'), true);
  });

  it('seedHash keeps only the latest row per identity and purpose', async () => {
    store.seedHash(A, 'invite', sha256('one'), new Date(Date.now() + 1000), new Date());
    store.seedHash(A, 'invite', sha256('two'), new Date(Date.now() + 1000), new Date());
    assert.equal(store.rows().length, 1);
    assert.equal(await store.redeem(A, 'invite', 'one'), false);
    assert.equal(await store.redeem(A, 'invite', 'two'), true);
  });
});
