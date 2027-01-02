import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import 'mocha';
import { DI, NewInstance } from '@spinajs/di';
import { Session } from '@spinajs/authn/contracts';
import type { AuthnFacts } from '@spinajs/authn/contracts';
import { FakeClock, MemorySessionIssuer } from '../../src/fakes/index.js';

const A = { type: 'user', id: 'a' };
const B = { type: 'user', id: 'b' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const facts = (over: Partial<AuthnFacts> = {}): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), ...over });

describe('MemorySessionIssuer', () => {
  it('restore builds the class registered as Session in its container', async () => {
    @NewInstance()
    class AppSession extends Session {}
    const container = DI.RootContainer.child();
    try {
      container.register(AppSession).as(Session);
      const issuer = new MemorySessionIssuer({ container });
      const h = await issuer.issue({ type: 'user', id: 'u1' }, facts());
      assert.ok((await issuer.restore(h.id)) instanceof AppSession);
      const plain = new MemorySessionIssuer();
      assert.equal((await plain.restore((await plain.issue({ type: 'user', id: 'u1' }, facts())).id))?.constructor, Session);
    } finally {
      await container.dispose();
    }
  });

  let clock: FakeClock;
  let s: MemorySessionIssuer;
  beforeEach(() => {
    clock = new FakeClock(new Date('2030-01-01T00:00:00Z'));
    clock.install();
    s = new MemorySessionIssuer();
  });
  afterEach(() => clock.uninstall());

  it('issues ids of at least 128 bits and stores only their hash', async () => {
    const h = await s.issue(A, facts());
    assert.equal(h.state, 'active');
    assert.ok(Buffer.from(h.id, 'base64url').length >= 16);
    assert.deepEqual(await s.storage.storedKeys(), [sha(h.id)]);
    assert.notEqual((await s.issue(A, facts())).id, h.id);
  });

  it('restores by raw id and refuses the stored hash as an id', async () => {
    const h = await s.issue(A, facts());
    const r = await s.restore(h.id);
    assert.deepEqual(r?.identity, A);
    assert.equal(r?.handle.id, h.id);
    assert.equal(await s.restore(sha(h.id)), null);
    for (const bad of ['unknown', '', 42, undefined]) assert.equal(await s.restore(bad as string), null);
  });

  it('puts the one-way handle in facts and the list', async () => {
    const h = await s.issue(A, facts());
    const r = (await s.restore(h.id))!;
    const [row] = await s.list(A);
    assert.equal(r.facts.sessionHandle, row.handle);
    assert.equal(row.handle, sha('authn-testing/handle\0' + sha(h.id)));
    assert.notEqual(row.handle, h.id);
    assert.notEqual(row.handle, sha(h.id));
  });

  it('expires after the idle time and slides on restore, capped by the absolute time', async () => {
    const h = await s.issue(A, facts());
    clock.advance(29 * 60_000);
    assert.ok(await s.restore(h.id));
    clock.advance(29 * 60_000);
    assert.ok(await s.restore(h.id));
    clock.advance(31 * 60_000);
    assert.equal(await s.restore(h.id), null);

    const capped = new MemorySessionIssuer({ idleMinutes: 30, absoluteMinutes: 40 });
    const c = await capped.issue(A, facts());
    clock.advance(25 * 60_000);
    assert.ok(await capped.restore(c.id));
    clock.advance(16 * 60_000);
    assert.equal(await capped.restore(c.id), null);
  });

  it('a pending session expires at the pending ttl and never slides', async () => {
    const h = await s.issue(A, facts(), { pending: { steps: ['fake'] } });
    assert.equal(h.state, 'pending');
    clock.advance(299_000);
    assert.equal((await s.restore(h.id))?.handle.state, 'pending');
    clock.advance(2000);
    assert.equal(await s.restore(h.id), null);
  });

  it('rotate gives a new id, keeps the data and kills the old id', async () => {
    const h = await s.issue(A, facts());
    await s.set(h, 'ActiveRole', 'editor');
    const before = (await s.restore(h.id))!.facts.sessionHandle;
    const n = await s.rotate(h);
    assert.notEqual(n.id, h.id);
    assert.equal(await s.restore(h.id), null);
    const r = (await s.restore(n.id))!;
    assert.equal(r.data.get('ActiveRole'), 'editor');
    assert.notEqual(r.facts.sessionHandle, before);
    assert.deepEqual(await s.storage.storedKeys(), [sha(n.id)]);
    await assert.rejects(s.rotate(h));
  });

  it('elevate turns pending into active aal2, merges facts and rotates', async () => {
    const h = await s.issue(A, facts(), { pending: { steps: ['fake'] } });
    const n = await s.elevate(h, { mfa: ['fake'] });
    assert.equal(n.state, 'active');
    assert.equal(await s.restore(h.id), null);
    const r = (await s.restore(n.id))!;
    assert.equal(r.facts.assurance, 'aal2');
    assert.deepEqual(r.facts.mfa, ['fake']);
    clock.advance(10 * 60_000);
    assert.ok(await s.restore(n.id));
  });

  it('elevate refuses an active session', async () => {
    const h = await s.issue(A, facts());
    await assert.rejects(s.elevate(h, {}));
    assert.ok(await s.restore(h.id));
  });

  it('set refuses the reserved keys', async () => {
    const h = await s.issue(A, facts());
    for (const key of ['Subject', 'Impersonator', 'State', 'authn:facts']) {
      await assert.rejects(s.set(h, key, 'x'), key);
    }
    await s.set(h, 'ok', 1);
    assert.equal((await s.restore(h.id))!.data.get('ok'), 1);
  });

  it('issue stores facts.impersonator as the row impersonator', async () => {
    const h = await s.issue(B, facts({ impersonator: A }));
    assert.deepEqual((await s.restore(h.id))!.facts.impersonator, A);
  });

  it('revoke ends one session', async () => {
    const h = await s.issue(A, facts());
    await s.revoke(h);
    assert.equal(await s.restore(h.id), null);
    await s.revoke(h);
  });

  it('revokeAll counts, honours except, and includes impersonations only on request', async () => {
    const a1 = await s.issue(A, facts());
    const a2 = await s.issue(A, facts());
    const b1 = await s.issue(B, facts());
    const imp = await s.issue(B, facts({ impersonator: A }));
    assert.equal(await s.revokeAll(A, { except: a1 }), 1);
    assert.equal(await s.restore(a2.id), null);
    assert.ok(await s.restore(a1.id));
    assert.ok(await s.restore(imp.id));
    assert.equal(await s.revokeAll(A, { includeImpersonations: true }), 2);
    assert.equal(await s.restore(imp.id), null);
    assert.equal(await s.restore(a1.id), null);
    assert.ok(await s.restore(b1.id));
    assert.equal(await s.revokeAll(A), 0);
  });

  it('revokeAll also ends pending sessions of the subject', async () => {
    const p = await s.issue(A, facts(), { pending: { steps: ['fake'] } });
    assert.equal(await s.revokeAll(A), 1);
    assert.equal(await s.restore(p.id), null);
  });

  it('list gives one-way handles, marks current and includes impersonations of the subject only', async () => {
    const a1 = await s.issue(A, facts());
    await s.issue(A, facts());
    await s.issue(B, facts({ impersonator: A }));
    const rows = await s.list(A, { current: a1 });
    assert.equal(rows.length, 2);
    assert.equal(rows.filter((r) => r.current).length, 1);
    assert.equal((await s.restore(a1.id))!.facts.sessionHandle, rows.find((r) => r.current)!.handle);
    assert.equal((await s.list(B)).length, 1);
    assert.deepEqual(
      rows.map((r) => r.createdAt.getTime()),
      [clock.now().getTime(), clock.now().getTime()],
    );
  });

  it('revokeHandle is owner-bound and takes the listed handle only', async () => {
    const a1 = await s.issue(A, facts());
    const imp = await s.issue(B, facts({ impersonator: A }));
    const [aRow] = await s.list(A);
    const [bRow] = await s.list(B);
    assert.equal(await s.revokeHandle(B, aRow.handle), false);
    assert.ok(await s.restore(a1.id));
    assert.equal(await s.revokeHandle(A, bRow.handle), false);
    assert.ok(await s.restore(imp.id));
    assert.equal(await s.revokeHandle(A, a1.id), false);
    assert.equal(await s.revokeHandle(A, sha(a1.id)), false);
    assert.equal(await s.revokeHandle(A, aRow.handle), true);
    assert.equal(await s.restore(a1.id), null);
    assert.equal(await s.revokeHandle(A, aRow.handle), false);
    assert.equal(await s.revokeHandle(B, bRow.handle), true);
  });

  it('list leaves out pending sessions', async () => {
    await s.issue(A, facts(), { pending: { steps: ['fake'] } });
    assert.deepEqual(await s.list(A), []);
  });

  it('elevate forces aal2 and keeps the row impersonator and handle', async () => {
    const h = await s.issue(B, facts({ impersonator: A }), { pending: { steps: ['fake'] } });
    const n = await s.elevate(h, { assurance: 'aal1', impersonator: B, sessionHandle: 'planted', mfa: ['fake'] });
    const r = (await s.restore(n.id))!;
    assert.equal(r.facts.assurance, 'aal2');
    assert.deepEqual(r.facts.impersonator, A);
    assert.equal(r.facts.sessionHandle, (await s.list(B))[0].handle);
    assert.equal(await s.revokeAll(A, { includeImpersonations: true }), 1);
  });

  it('restore hands out facts the caller cannot change', async () => {
    const h = await s.issue(A, facts());
    const r = (await s.restore(h.id))!;
    assert.throws(() => (r.facts.mfa as string[]).push('evil'));
    assert.deepEqual((await s.restore(h.id))!.facts.mfa, []);
  });
});
