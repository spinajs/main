import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnFacts, IdentityRef } from '@spinajs/authn/contracts';
import { FakeClock } from '@spinajs/authn-testing';
import { DefaultSessionIssuer, MemorySessionStore, SessionWriteConflict, UserSession, storageKeyOf } from '../src/index.js';
import type { ISession } from '../src/index.js';
import { runSingleEntryTouchConformance } from './conformance/session-provider-conformance.js';
import type { IConformanceExpiration } from './conformance/session-provider-conformance.js';
import { uncacheOwned, withSessionConfig } from './support.js';

const MIN = 60_000;
const alice: IdentityRef = { type: 'user', id: 'alice' };
const facts = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
const copy = (s: ISession): ISession => new UserSession({ ...s, Data: new Map(s.Data) });

/** Hands out copies and reads and writes in two steps, as the persistent stores do. */
class CopyingStore extends MemorySessionStore {
  public writes = 0;
  /** What other requests do between the read and the write of the next rounds of touch. */
  public readonly beforeWrite: (() => Promise<unknown>)[] = [];

  public override async restore(sessionId: string): Promise<ISession | null> {
    const row = await super.restore(sessionId);
    return row && copy(row);
  }

  public override async save(session: ISession): Promise<void> {
    await super.save(session);
    this.Sessions.set(session.SessionId, copy(session));
  }

  public override async touch(session: ISession, only?: string): Promise<boolean> {
    const read = () => {
      const row = this.Sessions.get(session.SessionId);
      return Promise.resolve(row ? { row, session: row } : null);
    };
    return this.renewStored(session, only, read, async (stored, next) => {
      await this.beforeWrite.shift()?.();
      const unchanged = this.Sessions.get(session.SessionId) === stored.row;
      if (unchanged) {
        this.writes++;
        this.Sessions.set(session.SessionId, next);
      }
      return unchanged;
    });
  }

  /** Runs `between` once, right before the next touch. */
  public beforeTouch(between: () => Promise<unknown>): void {
    const touch = this.touch.bind(this);
    this.touch = async (session, only) => {
      this.touch = touch;
      await between();
      return touch(session, only);
    };
  }
}

class Issuer extends DefaultSessionIssuer {
  public useStore(store: MemorySessionStore): void {
    this.Store = store;
  }
}

/** Adds an entry the way the docs offered it. */
class CountingIssuer extends Issuer {
  protected override async refresh(session: ISession): Promise<void> {
    session.Data.set('visits', ((session.Data.get('visits') as number | undefined) ?? 0) + 1);
    await super.refresh(session);
  }
}

const SESSION = { service: 'MemorySessionStore', expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 }, pendingTtlSeconds: 300, touchThresholdSeconds: 60 };

describe('a renewal writes one entry', () => {
  let clock: FakeClock;

  beforeEach(() => {
    clock = new FakeClock();
    clock.install();
  });

  afterEach(() => {
    clock.uninstall();
    uncacheOwned([DefaultSessionIssuer, SessionIssuer, Issuer, CountingIssuer, CopyingStore]);
  });

  async function setup(type: typeof Issuer = Issuer) {
    await withSessionConfig({ authn: { session: SESSION } }, [type, CopyingStore]);
    const issuer = await DI.resolve(type);
    const store = await DI.resolve(CopyingStore);
    issuer.useStore(store);
    const h = await issuer.issue(alice, facts());
    return { issuer, store, h, row: async () => (await store.restore(storageKeyOf(h.id)))! };
  }

  it('a restore that read the session before a set keeps the value of the set', async () => {
    const { issuer, store, h, row } = await setup();
    await issuer.set(h, 'cart', 1);
    clock.tick(2 * MIN);
    store.beforeTouch(() => issuer.set(h, 'cart', 2));

    expect(await issuer.restore(h.id)).to.not.equal(null);
    expect((await row()).Data.get('cart')).to.equal(2);
  });

  it('a set that read the session before a set of another key keeps both values', async () => {
    const { issuer, store, h, row } = await setup();
    await issuer.set(h, 'cart', 1);
    store.beforeTouch(() => issuer.set(h, 'cart', 2));
    await issuer.set(h, 'theme', 'dark');

    const { Data } = await row();
    expect([Data.get('cart'), Data.get('theme')]).to.deep.equal([2, 'dark']);
  });

  it('parallel restores write once when only the expiry moves, and none of them fails', async () => {
    const { issuer, store, h, row } = await setup();
    const issued = await row();
    // Stored under a shorter lifetime than the one configured now.
    await store.save({ ...issued, Expiration: issued.Expiration!.minus({ minutes: 25 }) });
    clock.tick(1000);

    const restored = await Promise.all(Array.from({ length: 30 }, () => issuer.restore(h.id)));

    expect(restored).to.not.include(null);
    expect(store.writes).to.equal(1);
    expect((await row()).Expiration!.toMillis()).to.equal(clock.now().getTime() + 30 * MIN);
  });

  it('a restore that loses to a parallel one in the last moment of the session leaves the user signed in', async () => {
    const { issuer, store, h, row } = await setup();
    clock.tick(30 * MIN - 1);
    store.beforeWrite.push(async () => {
      await issuer.restore(h.id);
      clock.tick(1);
    });

    expect(await issuer.restore(h.id)).to.not.equal(null);
    expect((await row()).Expiration!.toMillis()).to.equal(clock.now().getTime() - 1 + 30 * MIN);
  });

  it('an entry that an overridden refresh() adds is stored, as before', async () => {
    const { issuer, h, row } = await setup(CountingIssuer);
    for (let i = 0; i < 2; i++) {
      clock.tick(2 * MIN);
      await issuer.restore(h.id);
    }

    expect((await row()).Data.get('visits')).to.equal(2);
  });

  it('after ten lost writes a restore still answers the session, and a set throws', async () => {
    const { issuer, store, h, row } = await setup();
    clock.tick(2 * MIN);
    const stored = await row();
    const loseTenTimes = () => store.beforeWrite.push(...Array.from({ length: 10 }, () => () => store.save(stored)));

    loseTenTimes();
    expect(await issuer.restore(h.id)).to.not.equal(null);
    expect((await row()).Expiration!.toMillis(), 'the renewal was skipped').to.equal(stored.Expiration!.toMillis());

    loseTenTimes();
    const error: unknown = await issuer.set(h, 'theme', 'dark').catch((e: unknown) => e);
    expect(error).to.be.instanceOf(SessionWriteConflict);
    expect((await row()).Data.has('theme')).to.equal(false);
  });
});

describe('a store that hands out copies', () => {
  afterEach(() => uncacheOwned([CopyingStore]));

  const make = async (expiration: IConformanceExpiration) => {
    await withSessionConfig({ authn: { session: { service: 'MemorySessionStore', expiration } } }, [CopyingStore]);
    return DI.resolve(CopyingStore);
  };
  runSingleEntryTouchConformance(make);
});
