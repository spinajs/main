import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { SessionIssuer } from '@spinajs/authn/contracts';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA } from '../src/schema.js';
import type { AuthnFacts, IdentityRef, SessionHandle } from '@spinajs/authn/contracts';
import { FakeClock } from '@spinajs/authn-testing';
import { DefaultSessionIssuer, MemorySessionStore, SESSION_PENDING_STEPS_KEY, UserSession } from '../src/index.js';
import type { ISession } from '../src/index.js';
import shipped from '../src/config/session.js';
import { uncacheOwned, withSessionConfig } from './support.js';

const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');
const MIN = 60_000;

const alice: IdentityRef = { type: 'user', id: 'alice' };
const carol: IdentityRef = { type: 'user', id: 'carol' };

const facts = (over: Partial<AuthnFacts> = {}): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), ...over });

const SESSION_CONFIG = { authn: { session: { service: 'MemorySessionStore', expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 }, pendingTtlSeconds: 300 } } };

async function setup() {
  await withSessionConfig(SESSION_CONFIG, [DefaultSessionIssuer, SessionIssuer]);
  const issuer = await DI.resolve(DefaultSessionIssuer);
  const store = await DI.resolve(MemorySessionStore);
  await store.truncate();
  return { issuer, store };
}

const rowsOf = (store: MemorySessionStore) => (store as unknown as { Sessions: Map<string, ISession> }).Sessions;
const rowOf = (store: MemorySessionStore, h: SessionHandle) => rowsOf(store).get(sha256hex(h.id));

/** Runs `action` once, right before the store's next write (save or touch): a revocation landing between the issuer's read and write. */
function beforeNextWrite(store: MemorySessionStore, action: () => Promise<unknown>): void {
  const s = store as unknown as Record<'save' | 'touch', (...args: unknown[]) => Promise<unknown>>;
  const originals = { save: s.save, touch: s.touch };
  let fired = false;
  for (const name of ['save', 'touch'] as const) {
    s[name] = async (...args: unknown[]) => {
      if (!fired) {
        fired = true;
        s.save = originals.save;
        s.touch = originals.touch;
        await action();
      }
      return originals[name].apply(store, args);
    };
  }
}

const rejects = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch {
    return true;
  }
  return false;
};

describe('DefaultSessionIssuer hardening', () => {
  let clock: FakeClock | null = null;

  afterEach(() => {
    clock?.uninstall();
    clock = null;
    uncacheOwned([DefaultSessionIssuer, SessionIssuer]);
  });

  const fake = () => {
    clock = new FakeClock();
    clock.install();
    return clock;
  };

  describe('elevate', () => {
    it('SR-session fixation: elevate kills the pending id', async () => {
      const { issuer } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      const e = await issuer.elevate(pd, { mfa: ['totp'] });

      expect(e.id).to.not.equal(pd.id);
      expect(e.state).to.equal('active');
      expect(await issuer.restore(pd.id), 'the pending id is dead').to.be.null;
    });

    it('drops the pending entry, keeps Creation and switches to the active expiration', async () => {
      const c = fake();
      const { issuer, store } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      const creation = rowOf(store, pd)!.Creation.toMillis();
      expect(rowOf(store, pd)!.Expiration!.toMillis(), 'the pending TTL').to.equal(c.now().getTime() + 300_000);
      c.tick(60_000);

      const e = await issuer.elevate(pd, { mfa: ['totp'] });
      const row = rowOf(store, e)!;
      expect(row.State).to.equal('active');
      expect(row.Creation.toMillis()).to.equal(creation);
      expect(row.Expiration!.toMillis(), 'the active idle timeout from now').to.equal(c.now().getTime() + 30 * MIN);
      expect([...row.Data.keys()].filter((k) => k === 'authn:pending')).to.deep.equal([]);
    });

    it('sets aal2 and the passed steps, and ignores impersonator and sessionHandle in the input', async () => {
      const { issuer } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      const e = await issuer.elevate(pd, { mfa: ['totp'], assurance: 'aal1', impersonator: { type: 'user', id: 'mallory' }, sessionHandle: 'forged' });

      const r = (await issuer.restore(e.id))!;
      expect(r.facts.assurance).to.equal('aal2');
      expect([...r.facts.mfa]).to.deep.equal(['totp']);
      expect(r.facts.impersonator).to.equal(undefined);
      expect(r.facts.sessionHandle).to.not.equal('forged');
      expect(r.identity).to.deep.equal(alice);
    });

    it('refuses an active, an unknown and an expired session', async () => {
      const c = fake();
      const { issuer } = await setup();
      const active = await issuer.issue(alice, facts());
      expect(await rejects(issuer.elevate(active, { mfa: ['totp'] }))).to.be.true;
      expect(await rejects(issuer.elevate({ id: 'kQ7c1d0yYcH1m3S2bA9x_w', state: 'pending' }, {}))).to.be.true;

      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      c.tick(301_000);
      expect(await rejects(issuer.elevate(pd, { mfa: ['totp'] }))).to.be.true;
    });

    it('elevate of a pending row stored with NULL is refused', async () => {
      const { issuer, store } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      rowOf(store, pd)!.Expiration = undefined;

      expect(await rejects(issuer.elevate(pd, { mfa: ['totp'] })), 'one MFA code would give an aal2 session that never expires').to.be.true;
      expect(await issuer.restore(pd.id)).to.be.null;
      expect(await store.listBySubject(alice)).to.deep.equal([]);
    });

    it('an active row stored without Expiration stays live', async () => {
      const { issuer, store } = await setup();
      const active = await issuer.issue(alice, facts());
      rowOf(store, active)!.Expiration = undefined;

      expect(await issuer.restore(active.id)).to.not.be.null;
      expect(await store.listBySubject(alice)).to.have.length(1);
    });
  });

  describe('SR-07 pending sessions (store part)', () => {
    it('SR-07 a pending session is not listed and cannot be activated through set', async () => {
      const { issuer } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });

      expect(await rejects(issuer.set(pd, 'State', 'active'))).to.be.true;
      expect(await rejects(issuer.set(pd, 'authn:pending', null))).to.be.true;
      expect((await issuer.restore(pd.id))!.handle.state).to.equal('pending');
      expect(await issuer.list(alice)).to.deep.equal([]);
    });

    it('SR-07 use never extends a pending session', async () => {
      const c = fake();
      const { issuer } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      for (let i = 0; i < 5; i++) {
        c.tick(59_000);
        expect(await issuer.restore(pd.id)).to.not.be.null;
        await issuer.set(pd, 'Probe', i);
      }
      c.tick(6_000);
      expect(await issuer.restore(pd.id)).to.be.null;
    });

    it('SR-07 a store touch with an active view leaves the session pending for the issuer', async () => {
      const { issuer, store } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      const row = rowOf(store, pd)!;

      const forged = new UserSession({ SessionId: row.SessionId, Subject: row.Subject, State: 'active', Expiration: row.Expiration, Data: new Map(row.Data) });
      const touched = await store.touch(forged);

      expect((await issuer.restore(pd.id))!.handle.state).to.equal('pending');
      expect(await issuer.list(alice)).to.deep.equal([]);
      expect(touched).to.equal(false);
    });
  });

  describe('pending state (A09 store part)', () => {
    it('pendingTtlSeconds comes from the schema default, 300 seconds, not from the shipped config', async () => {
      const session = (AUTHN_SESSION_CONFIGURATION_SCHEMA as unknown as { properties: Record<string, { default?: unknown }> }).properties;
      expect(session.pendingTtlSeconds.default).to.equal(300);
      expect(shipped.authn.session).to.not.have.property('pendingTtlSeconds');

      await withSessionConfig({});
      expect(DI.get(Configuration)!.get('authn.session.pendingTtlSeconds')).to.equal(300);
    });

    it('without a pendingTtlSeconds the schema filled, a pending session expires at once', async () => {
      const c = fake();
      await withSessionConfig(SESSION_CONFIG, [DefaultSessionIssuer, SessionIssuer]);
      // Taken out of the checked tree: the schema fills the default at boot and on set().
      delete DI.get(Configuration)!.get<{ pendingTtlSeconds?: number }>('authn.session').pendingTtlSeconds;
      const issuer = await DI.resolve(DefaultSessionIssuer);
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      expect(rowOf(store, pd)!.Expiration!.toMillis()).to.equal(c.now().getTime());
    });

    it('restore of a pending session carries its steps, read-only, under SESSION_PENDING_STEPS_KEY', async () => {
      const { issuer } = await setup();
      expect(SESSION_PENDING_STEPS_KEY).to.equal('authn:pendingSteps');
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp', 'webauthn'] } });

      const steps = (await issuer.restore(pd.id))!.data.get(SESSION_PENDING_STEPS_KEY) as string[];
      expect(steps).to.deep.equal(['totp', 'webauthn']);
      expect(Object.isFrozen(steps), 'read-only').to.be.true;
      expect(() => steps.push('none')).to.throw(TypeError);
      expect((await issuer.restore(pd.id))!.data.get(SESSION_PENDING_STEPS_KEY)).to.deep.equal(['totp', 'webauthn']);
    });

    it('set refuses SESSION_PENDING_STEPS_KEY', async () => {
      const { issuer } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      const refused = await issuer.set(pd, SESSION_PENDING_STEPS_KEY, []).catch((e: Error) => e);
      expect(refused).to.be.instanceOf(InvalidArgument);
      expect((await issuer.restore(pd.id))!.data.get(SESSION_PENDING_STEPS_KEY)).to.deep.equal(['totp']);
    });

    it('an active session never carries the pending steps, issued active or elevated', async () => {
      const { issuer, store } = await setup();
      const active = await issuer.issue(alice, facts());
      expect((await issuer.restore(active.id))!.data.has(SESSION_PENDING_STEPS_KEY)).to.be.false;

      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      const e = await issuer.elevate(pd, { mfa: ['totp'] });
      expect((await issuer.restore(e.id))!.data.has(SESSION_PENDING_STEPS_KEY)).to.be.false;

      // A stray pending entry on an active row (a store bug, a hand-edited row) is still not exposed.
      rowOf(store, e)!.Data.set('authn:pending', { steps: ['totp'] });
      expect((await issuer.restore(e.id))!.data.has(SESSION_PENDING_STEPS_KEY)).to.be.false;
    });

    it('SR-07 set and rotate measure the pending TTL from issue, never from use', async () => {
      const c = fake();
      const { issuer, store } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      const deadline = c.now().getTime() + 300_000;

      c.tick(200_000);
      await issuer.set(pd, 'Ip', '203.0.113.7');
      expect(rowOf(store, pd)!.Expiration!.toMillis(), 'set').to.equal(deadline);
      expect((await issuer.restore(pd.id))!.data.get('Ip')).to.equal('203.0.113.7');

      const rotated = await issuer.rotate(pd);
      expect(rotated.state).to.equal('pending');
      expect(rowOf(store, rotated)!.Expiration!.toMillis(), 'rotate').to.equal(deadline);

      c.tick(101_000);
      expect(await issuer.restore(rotated.id)).to.be.null;
    });

    it('SR-session absolute timeout: elevate never sets an expiration past Creation + maxLifetime', async () => {
      const c = fake();
      await withSessionConfig({ authn: { session: { ...SESSION_CONFIG.authn.session, expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 32 } } } }, [DefaultSessionIssuer, SessionIssuer]);
      const issuer = await DI.resolve(DefaultSessionIssuer);
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      const cap = c.now().getTime() + 32 * MIN;

      c.tick(4 * MIN);
      const e = await issuer.elevate(pd, { mfa: ['totp'] });
      expect(rowOf(store, e)!.Expiration!.toMillis()).to.equal(cap);
    });
  });

  describe('SR-session revocation: a write never undoes a concurrent revocation', () => {
    it('restore (idle refresh) after a ban does not bring the session back', async () => {
      const c = fake();
      const { issuer, store } = await setup();
      const h = await issuer.issue(alice, facts());
      c.tick(2 * MIN);

      beforeNextWrite(store, () => issuer.revokeAll(alice));
      await issuer.restore(h.id);

      expect(await issuer.restore(h.id)).to.be.null;
      expect(rowsOf(store).size).to.equal(0);
    });

    it('set after a ban fails and does not bring the session back', async () => {
      const { issuer, store } = await setup();
      const h = await issuer.issue(alice, facts());

      beforeNextWrite(store, () => issuer.revokeAll(alice));
      expect(await rejects(issuer.set(h, 'ActiveRole', 'editor'))).to.be.true;

      expect(await issuer.restore(h.id)).to.be.null;
      expect(rowsOf(store).size).to.equal(0);
    });

    it('rotate after a ban fails and leaves no working session', async () => {
      const { issuer, store } = await setup();
      const h = await issuer.issue(alice, facts());

      beforeNextWrite(store, () => issuer.revokeAll(alice));
      expect(await rejects(issuer.rotate(h))).to.be.true;

      expect(await issuer.restore(h.id)).to.be.null;
      expect(rowsOf(store).size, 'no rotated row survives').to.equal(0);
    });

    it('elevate after a ban fails and leaves no working session', async () => {
      const { issuer, store } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });

      beforeNextWrite(store, () => issuer.revokeAll(alice));
      expect(await rejects(issuer.elevate(pd, { mfa: ['totp'] }))).to.be.true;

      expect(rowsOf(store).size).to.equal(0);
    });

    it('rotate after a logout of the old id fails and leaves no working session', async () => {
      const { issuer, store } = await setup();
      const h = await issuer.issue(alice, facts());

      beforeNextWrite(store, () => issuer.revoke(h));
      expect(await rejects(issuer.rotate(h))).to.be.true;
      expect(rowsOf(store).size).to.equal(0);
    });

    it('of parallel rotations of one session exactly one succeeds and leaves one working session', async () => {
      const { issuer, store } = await setup();
      const h = await issuer.issue(alice, facts());

      const results = await Promise.allSettled([issuer.rotate(h), issuer.rotate(h), issuer.rotate(h)]);
      const won = results.filter((r): r is PromiseFulfilledResult<SessionHandle> => r.status === 'fulfilled');
      expect(won).to.have.length(1);
      for (const r of results.filter((x) => x.status === 'rejected')) {
        expect((r as PromiseRejectedResult).reason).to.be.instanceOf(InvalidOperation);
      }
      expect(rowsOf(store).size).to.equal(1);
      expect(await issuer.restore(won[0].value.id)).to.not.be.null;
    });

    it('of parallel elevations of one pending session exactly one succeeds', async () => {
      const { issuer, store } = await setup();
      const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });

      const results = await Promise.allSettled([issuer.elevate(pd, { mfa: ['totp'] }), issuer.elevate(pd, { mfa: ['totp'] })]);
      expect(results.filter((r) => r.status === 'fulfilled')).to.have.length(1);
      expect(rowsOf(store).size).to.equal(1);
    });

  });

  describe('a write keeps what another request stored meanwhile', () => {
    let clock: FakeClock;
    beforeEach(() => {
      clock = new FakeClock();
      clock.install();
    });
    afterEach(() => clock.uninstall());

    it('a restore that read the session before a set does not undo it', async () => {
      const { issuer, store } = await setup();
      const h = await issuer.issue(alice, facts());
      await issuer.set(h, 'cart', 1);
      clock.set(new Date(clock.now().getTime() + 2 * MIN));
      beforeNextWrite(store, () => issuer.set(h, 'cart', 2));

      expect(await issuer.restore(h.id)).to.not.equal(null);

      expect(rowOf(store, h)!.Data.get('cart')).to.equal(2);
      expect(rowOf(store, h)!.Data.get('authn:lastSeenAt')).to.equal(clock.now().getTime());
    });

    it('a set that read the session before a set of another key does not undo it', async () => {
      const { issuer, store } = await setup();
      const h = await issuer.issue(alice, facts());
      await issuer.set(h, 'cart', 1);
      beforeNextWrite(store, () => issuer.set(h, 'cart', 2));

      await issuer.set(h, 'theme', 'dark');

      expect(rowOf(store, h)!.Data.get('cart')).to.equal(2);
      expect(rowOf(store, h)!.Data.get('theme')).to.equal('dark');
    });
  });

  describe('malformed handles', () => {
    for (const bad of [undefined, null, 42, '', 'x'.repeat(129)]) {
      it(`answers a malformed handle id (${String(bad).slice(0, 12)}) without a TypeError`, async () => {
        const { issuer } = await setup();
        const h = { id: bad, state: 'active' } as unknown as SessionHandle;
        await issuer.revoke(h);
        expect(await issuer.revokeAll(carol, { except: h })).to.equal(0);
        expect(await issuer.list(carol, { current: h })).to.deep.equal([]);
        for (const p of [issuer.rotate(h), issuer.set(h, 'k', 'v'), issuer.elevate(h, {})]) {
          try {
            await p;
            expect.fail('must reject');
          } catch (e) {
            expect(e).to.not.be.instanceOf(TypeError);
            expect(e).to.be.instanceOf(InvalidArgument);
          }
        }
      });
    }

    it('refuses a reserved key with InvalidArgument and an unknown session with InvalidOperation', async () => {
      const { issuer } = await setup();
      const h = await issuer.issue(alice, facts());
      const reserved = await issuer.set(h, 'authn:facts', {}).catch((e: Error) => e);
      expect(reserved).to.be.instanceOf(InvalidArgument);
      const unknown = await issuer.rotate({ id: 'kQ7c1d0yYcH1m3S2bA9x_w', state: 'active' }).catch((e: Error) => e);
      expect(unknown).to.be.instanceOf(InvalidOperation);
      const active = await issuer.elevate(h, {}).catch((e: Error) => e);
      expect(active).to.be.instanceOf(InvalidOperation);
    });
  });
});
