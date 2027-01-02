import { expect } from 'chai';
import { DateTime } from 'luxon';
import { AsyncService } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

import { SessionExpirationProvider, SessionProvider } from '../src/contracts.js';
import type { ISession } from '../src/contracts.js';
import * as contracts from '../src/contracts.js';
import * as index from '../src/index.js';
import { RacedStore, UNREADABLE_INSTANTS, alice } from './support.js';

class FixedExpiration extends SessionExpirationProvider {
  initial(s: ISession): DateTime | undefined {
    return s.Creation.plus({ minutes: 30 });
  }
  renew(_s: ISession): DateTime | undefined {
    return DateTime.now().plus({ minutes: 30 });
  }
}

class ConstantExpiration extends SessionExpirationProvider {
  constructor(private readonly at: DateTime | undefined) {
    super();
  }
  initial(_s: ISession): DateTime | undefined {
    return this.at;
  }
  renew(_s: ISession): DateTime | undefined {
    return this.at;
  }
}

/** A store outside DI, whose protected helpers a test can call. */
class MemoryStore extends RacedStore {
  constructor(expiration: SessionExpirationProvider = new FixedExpiration()) {
    super();
    this.Expiration = expiration;
  }
  initial(s: ISession): void {
    this.applyInitialExpiration(s);
  }
  renewed(s: ISession): void {
    this.applyRenewedExpiration(s);
  }
  expired(s: ISession): boolean {
    return this.isExpired(s);
  }
}

const session = (id: string, over: Partial<ISession> = {}): ISession => ({ SessionId: id, Subject: alice, State: 'active', Creation: DateTime.now(), Data: new Map(), ...over });

/** The package's public runtime surface; contracts plus the session building blocks. */
const PUBLIC_EXPORTS = [
  'AUTHN_SESSION_CONFIGURATION_SCHEMA',
  'AbsoluteExpiration',
  'DefaultSessionIssuer',
  'MemorySessionStore',
  'PUBLIC_DEFAULT_COOKIE_SECRET',
  'SESSION_COOKIE_BASE_NAME',
  'SESSION_IP_KEY',
  'SESSION_PENDING_STEPS_KEY',
  'SESSION_USER_AGENT_KEY',
  'SessionExpirationProvider',
  'SessionProvider',
  'SessionWriteConflict',
  'SlidingCappedExpiration',
  'SlidingExpiration',
  'StoredSessionReader',
  'UserSession',
  'appEnvOf',
  'assertSessionCookieSecret',
  'belongsTo',
  'clearSessionCookie',
  'cookieMaxAge',
  'decodeSessionData',
  'encodeSessionData',
  'peekingSessions',
  'refFromKey',
  'refMatches',
  'sessionCookie',
  'sessionCookieName',
  'sessionCookieOptions',
  'sessionCookieSameSite',
  'sessionHandleOf',
  'storageKeyOf',
];

describe('@spinajs/authn-session contracts', () => {
  describe('runtime', () => {
    it('contracts.ts exports its classes and the package index re-exports them', () => {
      expect(Object.keys(contracts).sort()).to.deep.eq(['SessionExpirationProvider', 'SessionProvider', 'SessionWriteConflict']);
      expect(index.SessionProvider).to.eq(SessionProvider);
      expect(index.SessionExpirationProvider).to.eq(SessionExpirationProvider);
      expect(Object.keys(index).sort()).to.deep.eq(PUBLIC_EXPORTS);
      expect(Object.getPrototypeOf(SessionProvider)).to.eq(AsyncService);
      expect(Object.getPrototypeOf(SessionExpirationProvider)).to.eq(Function.prototype);
    });
  });

  describe('renewStored', () => {
    const LATER = DateTime.fromMillis(Date.now() + 3_600_000);
    const put = (store: MemoryStore, over: Partial<ISession>) => store.save(session('h1', { Expiration: LATER, ...over }));
    const entries = async (store: MemoryStore) => Object.fromEntries((await store.restore('h1'))?.Data ?? []);
    const data = (o: Record<string, unknown>) => new Map(Object.entries(o));
    const view = (o: Record<string, unknown>) => session('h1', { Expiration: LATER, Data: data(o) });

    it('a lost write reads again and keeps the entries stored meanwhile', async () => {
      const store = new MemoryStore();
      await put(store, { Data: data({ cart: 1 }) });
      store.beforeWrite = [1, 2].map((n) => () => put(store, { Data: data({ cart: 2, n }) }));
      expect(await store.touch(view({ cart: 1, theme: 'dark' }), 'theme')).to.eq(true);
      expect(store.beforeWrite, 'both writes came first').to.have.length(0);
      expect(store.writes).to.eq(1);
      expect(await entries(store)).to.deep.eq({ cart: 2, n: 2, theme: 'dark' });
    });

    it('ends without a write once somebody else wrote the same entry', async () => {
      const store = new MemoryStore();
      const at = DateTime.now();
      await put(store, { Data: data({ seen: at }) });
      const caller = view({ seen: 'mine' });
      // The same instant as another object is no change; another value is one.
      const renewed = LATER.plus({ minutes: 1 });
      store.beforeWrite = [DateTime.fromMillis(at.toMillis(), { zone: at.zone }), 'theirs'].map((seen) => () => put(store, { Expiration: renewed, Data: data({ seen }) }));
      expect(await store.touch(caller, 'seen')).to.eq(false);
      expect(store.beforeWrite, 'the same instant did not end it').to.have.length(0);
      expect(store.writes).to.eq(0);
      expect(await entries(store)).to.deep.eq({ seen: 'theirs' });
      expect(caller.Expiration, 'the view takes the end the other write stored').to.eq(renewed);
    });

    it('writes nothing when the row is deleted, ends or changes its State between two rounds', async () => {
      const changes: ((store: MemoryStore) => Promise<unknown>)[] = [(s) => s.delete('h1'), (s) => put(s, { State: 'pending' }), (s) => put(s, { Expiration: DateTime.fromMillis(1) })];
      for (const change of changes) {
        const store = new MemoryStore();
        await put(store, {});
        store.beforeWrite = [() => put(store, { Data: data({ n: 1 }) }), () => change(store)];
        expect(await store.touch(view({ theme: 'dark' }), 'theme')).to.eq(false);
        expect(store.beforeWrite).to.have.length(0);
        expect(store.writes).to.eq(0);
        expect(await entries(store)).to.not.have.property('theme');
      }
    });
  });

  describe('expiration helpers', () => {
    it('an active session gets its initial and renewed expiration from the strategy', () => {
      const store = new MemoryStore();
      const s = session('h1', { Creation: DateTime.fromMillis(0) });
      store.initial(s);
      expect(s.Expiration!.toMillis()).to.eq(30 * 60 * 1000);
      store.renewed(s);
      expect(s.Expiration!.toMillis()).to.be.greaterThan(Date.now());
    });

    it('a pending session is never extended (A09)', async () => {
      const store = new MemoryStore();
      const until = DateTime.now().plus({ seconds: 300 });
      const s = session('p1', { State: 'pending', Expiration: until });
      store.renewed(s);
      expect(s.Expiration).to.eq(until);
      await store.save(s);
      expect(await store.touch(s)).to.eq(false);
      expect(s.Expiration).to.eq(until);
    });

    it('a renewal never gives a pending view without an expiration the active TTL (A09)', () => {
      const store = new MemoryStore();
      const s = session('p3', { State: 'pending' });
      store.renewed(s);
      expect(s.Expiration).to.eq(undefined);
    });

    it('a pending session without its own expiration is refused, not given the active TTL', async () => {
      const store = new MemoryStore();
      expect(() => store.initial(session('p1', { State: 'pending' }))).to.throw(/pendingTtlSeconds/);
      let err: unknown;
      await store.save(session('p2', { State: 'pending' })).catch((e) => (err = e));
      expect(err).to.be.instanceOf(InvalidOperation);
      expect(await store.restore('p2')).to.eq(null);
    });

    it('an expired row counts as absent; no expiration never expires', async () => {
      const store = new MemoryStore();
      expect(store.expired(session('a', { Expiration: DateTime.now().minus({ seconds: 1 }) }))).to.eq(true);
      expect(store.expired(session('b', { Expiration: DateTime.now().plus({ minutes: 1 }) }))).to.eq(false);
      expect(store.expired(session('c'))).to.eq(false);
      await store.save(session('d', { Expiration: DateTime.now().minus({ seconds: 1 }) }));
      expect(await store.restore('d')).to.eq(null);
    });

    it('isExpired: a pending session without Expiration is expired; an active one is not', () => {
      const store = new MemoryStore();
      expect(store.expired(session('p1', { State: 'pending' })), 'one MFA code would turn it into an aal2 session at any later time').to.eq(true);
      expect(store.expired(session('p2', { State: 'pending', Expiration: DateTime.now().plus({ minutes: 5 }) }))).to.eq(false);
      expect(store.expired(session('a1')), 'a never-expiring active session stays live').to.eq(false);
      expect(store.expired(Object.assign(session('p3', { State: 'pending' }), { Expiration: null })), 'a literal null from untyped store code').to.eq(true);
      expect(store.expired(Object.assign(session('a2'), { Expiration: null })), 'an active session with null stays live').to.eq(false);
    });

    it('an expiration that is not a valid instant counts as passed; only an absent one never expires', () => {
      const store = new MemoryStore();
      for (const [label, at] of UNREADABLE_INSTANTS) {
        expect(at.isValid, `${label} is invalid`).to.eq(false);
        expect(store.expired(session('u', { Expiration: at })), label).to.eq(true);
      }
      expect(store.expired(session('far', { Expiration: DateTime.fromISO('9999-12-31T23:59:59Z') }))).to.eq(false);
      expect(store.expired(session('none', { Expiration: undefined }))).to.eq(false);
    });

    it('a session whose Creation is not a valid instant counts as expired, whatever its Expiration', () => {
      const store = new MemoryStore();
      const future = DateTime.now().plus({ hours: 1 });
      for (const [label, at] of UNREADABLE_INSTANTS) {
        expect(store.expired(session('u', { Creation: at, Expiration: future })), `${label}, future Expiration`).to.eq(true);
        expect(store.expired(session('u', { Creation: at })), `${label}, no Expiration`).to.eq(true);
      }
      // The db store's ORM hands an unreadable CreatedAt over as null.
      expect(store.expired(Object.assign(session('n', { Expiration: future }), { Creation: null })), 'null Creation').to.eq(true);
      expect(store.expired(session('ok', { Expiration: future }))).to.eq(false);
    });

    it('a Creation in the future (clock skew, a shifted zone) is a readable instant and does not expire the session', () => {
      const store = new MemoryStore();
      const ahead = DateTime.now().plus({ hours: 5 });
      expect(store.expired(session('ahead', { Creation: ahead })), 'no Expiration').to.eq(false);
      expect(store.expired(session('ahead', { Creation: ahead, Expiration: DateTime.now().plus({ minutes: 30 }) })), 'future Expiration').to.eq(false);
      expect(store.expired(session('epoch', { Creation: DateTime.fromMillis(0) })), 'the epoch is a readable Creation').to.eq(false);
    });

    it('a strategy result that is not a valid instant is stored as the epoch, a valid past instant; an absent one stays absent', () => {
      for (const [label, at] of UNREADABLE_INSTANTS) {
        const store = new MemoryStore(new ConstantExpiration(at));
        const s = session('u');
        store.initial(s);
        expect(s.Expiration?.isValid, `${label}: initial is valid`).to.eq(true);
        expect(s.Expiration?.toMillis(), `${label}: initial`).to.eq(0);
        s.Expiration = DateTime.now().plus({ hours: 1 });
        store.renewed(s);
        expect(s.Expiration?.isValid, `${label}: renewed is valid`).to.eq(true);
        expect(s.Expiration?.toMillis(), `${label}: renewed`).to.eq(0);
        expect(store.expired(s), label).to.eq(true);
      }

      const never = new MemoryStore(new ConstantExpiration(undefined));
      const s = session('never');
      never.initial(s);
      expect(s.Expiration).to.eq(undefined);
      never.renewed(s);
      expect(s.Expiration).to.eq(undefined);
      expect(never.expired(s)).to.eq(false);
    });

    it('a session whose Creation is not a valid instant gets the epoch as its expiry, also from a strategy that means never', () => {
      for (const [label, at] of UNREADABLE_INSTANTS) {
        const store = new MemoryStore(new ConstantExpiration(undefined));
        const s = session('u', { Creation: at });
        store.initial(s);
        expect(s.Expiration?.toMillis(), `${label}: initial`).to.eq(0);
        s.Expiration = DateTime.now().plus({ hours: 1 });
        store.renewed(s);
        expect(s.Expiration?.toMillis(), `${label}: renewed`).to.eq(0);
      }
    });
  });
});
