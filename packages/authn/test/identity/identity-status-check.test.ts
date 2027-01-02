import assert from 'node:assert/strict';
import 'mocha';

import { IdentityStatusCheck } from '../../src/index.js';
import type { IdentityStatus } from '../../src/index.js';
import { buildCore, useHarnessLog } from '../behaviour/harness.js';
import type { CoreParts } from '../behaviour/harness.js';

describe('IdentityStatusCheck', function () {
  this.timeout(30000);

  useHarnessLog();

  let parts: CoreParts;
  let check: IdentityStatusCheck;

  beforeEach(async () => {
    parts = await buildCore();
    check = await parts.child.resolve(IdentityStatusCheck);
  });

  afterEach(() => parts.dispose());

  const add = (login: string, status: Partial<IdentityStatus> = {}) => parts.identities.add({ login, status });

  it('answers the first refusing status flag, or null for an active identity', async () => {
    assert.strictEqual(await check.refusal(add('ok')), null);
    assert.strictEqual(await check.refusal(add('inactive', { active: false })), 'inactive');
    assert.strictEqual(await check.refusal(add('banned', { banned: true, active: false })), 'banned');
    assert.strictEqual(await check.refusal(add('deleted', { deleted: true, banned: true })), 'deleted');
    assert.strictEqual(await check.refusal({ type: 'user', id: 'nobody' }), 'unknown_identity');
  });

  it('asks the store about every type but service and agent, so an unknown type is refused', async () => {
    for (const type of ['service', 'agent']) assert.strictEqual(await check.refusal({ type, id: 'x1' }, { requireVerifiedAddress: true }), null);
    assert.deepStrictEqual(parts.identities.calls.status, []);
    assert.strictEqual(await check.refusal({ type: 'robot', id: 'r1' }), 'unknown_identity');
  });

  it('asks the store about the owner of a credential whatever its type', async () => {
    const service = parts.identities.add({ type: 'service', login: 'ci', status: { banned: true } });
    assert.strictEqual(await check.ownerRefusal(service), 'banned');
    assert.strictEqual(await check.ownerRefusal({ type: 'agent', id: 'a1' }), 'unknown_identity');
    assert.strictEqual(await check.ownerRefusal(add('ok')), null);
  });

  it('refuses an unverified address only when asked to, and never one the store does not track', async () => {
    const unverified = add('unverified', { addressVerified: false });
    assert.strictEqual(await check.refusal(unverified, { requireVerifiedAddress: true }), 'unverified_address');
    assert.strictEqual(await check.refusal(unverified, { requireVerifiedAddress: false }), null);
    assert.strictEqual(await check.refusal(unverified), null);
    for (const id of [add('verified', { addressVerified: true }), add('untracked')]) assert.strictEqual(await check.refusal(id, { requireVerifiedAddress: true }), null);
  });

  it('keeps the reason of the status before the one of the address', async () => {
    assert.strictEqual(await check.refusal(add('inactive', { active: false, addressVerified: false }), { requireVerifiedAddress: true }), 'inactive');
    assert.strictEqual(await check.refusal(add('banned', { banned: true, addressVerified: false }), { requireVerifiedAddress: true }), 'banned');
  });
});
