import { DI, Injectable } from '@spinajs/di';
import { expect } from 'chai';
import { DateTime, Settings } from 'luxon';
import { SessionExpirationProvider, SessionProvider } from '../src/contracts.js';
import type { ISession } from '../src/contracts.js';
import { MemorySessionStore, UserSession } from '../src/index.js';
import { uncacheOwned, withSessionConfig } from './support.js';

const alice = { type: 'user', id: 'alice' } as const;

/** A strategy under which a session never expires: both methods give no instant. */
@Injectable(SessionExpirationProvider)
class NeverExpiration extends SessionExpirationProvider {
  public initial(): DateTime | undefined {
    return undefined;
  }

  public renew(): DateTime | undefined {
    return undefined;
  }
}

/** Runs `check` with luxon's clock moved forward, then puts the clock back. */
async function later<T>(minutes: number, check: () => Promise<T>): Promise<T> {
  const at = Date.now() + minutes * 60_000;
  Settings.now = () => at;
  try {
    return await check();
  } finally {
    Settings.now = () => Date.now();
  }
}

describe('Session provider tests', () => {
  beforeEach(async () => {
    // The SessionProvider base autoinjects its expiration strategy (authn.session.expiration).
    await withSessionConfig({ authn: { session: { service: 'MemorySessionStore' } } });
  });

  afterEach(() => {
    uncacheOwned();
  });

  it('should update & restore session', async () => {
    const session = new UserSession({ SessionId: 'k-restore', Subject: alice, State: 'active' });
    const provider = await DI.resolve(SessionProvider);

    await provider.save(session);

    const restored = await provider.restore(session.SessionId);

    expect(restored instanceof UserSession).to.be.true;
  });

  it('should delete session', async () => {
    const session = new UserSession({ SessionId: 'k-delete', Subject: alice, State: 'active' });
    const provider = await DI.resolve(SessionProvider);

    await provider.save(session);
    await provider.delete(session.SessionId);

    const restored = await provider.restore(session.SessionId);

    expect(restored).to.be.null;
  });

  it('drops expired rows that are never restored again once enough sessions are saved', async () => {
    const store = await DI.resolve(MemorySessionStore);
    await store.truncate();
    const rows = () => (store as unknown as { Sessions: Map<string, ISession> }).Sessions;

    await store.save(new UserSession({ SessionId: 'k-abandoned', Subject: alice, State: 'active', Expiration: DateTime.now().minus({ minutes: 1 }) }));
    await store.save(new UserSession({ SessionId: 'k-live', Subject: alice, State: 'active' }));
    for (let i = 0; i < 256; i++) {
      await store.save(new UserSession({ SessionId: `k-fill-${i}`, Subject: alice, State: 'active' }));
    }

    expect(rows().has('k-abandoned')).to.equal(false);
    expect(rows().has('k-live')).to.equal(true);
    expect(await store.listBySubject(alice)).to.have.length(257);
  });

  it('a session whose expiration is not a valid instant is treated as an expired one', async () => {
    const store = await DI.resolve(MemorySessionStore);
    const outcome = async (Expiration: DateTime) => {
      await store.truncate();
      const make = (SessionId: string) => new UserSession({ SessionId, Subject: alice, State: 'active', Expiration });
      await store.save(make('k-restore'));
      await store.save(make('k-touch'));
      await store.save(make('k-revoke'));
      return {
        listed: (await store.listBySubject(alice)).length,
        touched: await store.touch(make('k-touch')),
        restored: await store.restore('k-restore'),
        deletedAgain: await store.delete('k-restore'),
        revoked: await store.deleteBySubject(alice),
        left: (await store.listBySubject(alice)).length,
      };
    };

    const expired = await outcome(DateTime.now().minus({ minutes: 1 }));
    expect(expired).to.deep.equal({ listed: 0, touched: false, restored: null, deletedAgain: false, revoked: 0, left: 0 });
    for (const invalid of [DateTime.invalid('test'), DateTime.fromISO('not a date'), DateTime.fromSeconds(1e13)]) {
      expect(await outcome(invalid), invalid.invalidReason ?? '').to.deep.equal(expired);
    }
  });

  describe('touch of a view that is not the stored object', () => {
    const carol = { type: 'user', id: 'carol' } as const;
    const mallory = { type: 'user', id: 'mallory' } as const;

    it('touch with an active view never activates a row stored as pending', async () => {
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(new UserSession({ SessionId: 'k-pending', Subject: alice, State: 'pending', Expiration: fixed }));

      const view = new UserSession({ SessionId: 'k-pending', Subject: alice, State: 'active', Expiration: fixed });
      expect(await store.touch(view)).to.equal(false);

      const after = (await store.restore('k-pending'))!;
      expect(after.State, 'a pre-MFA session must never become active through touch (SR-07)').to.equal('pending');
      expect(after.Expiration!.toMillis()).to.equal(fixed.toMillis());
    });

    it('touch keeps the stored Subject and Impersonator', async () => {
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const creation = DateTime.now().minus({ minutes: 1 });
      await store.save(new UserSession({ SessionId: 'k-identity', Subject: alice, Impersonator: carol, State: 'active', Creation: creation, ExternalKey: 'ext-1' }));

      await store.touch(new UserSession({ SessionId: 'k-identity', Subject: mallory, State: 'active', ExternalKey: 'ext-2' }));

      const after = (await store.restore('k-identity'))!;
      expect(after.Subject).to.deep.equal(alice);
      expect(after.Impersonator).to.deep.equal(carol);
      expect(after.Creation.toMillis()).to.equal(creation.toMillis());
      expect(after.ExternalKey).to.equal('ext-1');
    });

    it('touch of a view in the stored State writes its Data and the renewed Expiration', async () => {
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const soon = DateTime.now().plus({ minutes: 1 });
      await store.save(new UserSession({ SessionId: 'k-write', Subject: alice, State: 'active', Expiration: soon }));

      const view = new UserSession({ SessionId: 'k-write', Subject: alice, State: 'active', Expiration: soon });
      view.Data.set('Ip', '203.0.113.7');
      expect(await store.touch(view)).to.equal(true);

      const after = (await store.restore('k-write'))!;
      expect(after.Data.get('Ip')).to.equal('203.0.113.7');
      expect(after.Expiration!.toMillis()).to.equal(view.Expiration!.toMillis());
      expect(after.Expiration!.toMillis()).to.be.greaterThan(soon.toMillis());
    });

    it('touch never stores the view object: a later change to the view does not reach the row', async () => {
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(new UserSession({ SessionId: 'k-view', Subject: alice, State: 'pending', Expiration: fixed }));

      const view = new UserSession({ SessionId: 'k-view', Subject: alice, State: 'pending', Expiration: fixed });
      await store.touch(view);
      view.State = 'active';

      expect((await store.restore('k-view'))!.State).to.equal('pending');
    });
  });

  describe('the memory store shares no session object and no Data map with its callers', () => {
    const TENANT_KEY = 'authn:tenant';

    class TaggedSession extends UserSession {
      public Tag = 'untagged';
    }

    async function saved(SessionId: string) {
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const session = new UserSession({ SessionId, Subject: alice, State: 'active' });
      session.Data.set(TENANT_KEY, 'acme');
      session.Data.set('Ip', '203.0.113.7');
      await store.save(session);
      return { store, session };
    }

    const rowOf = async (store: MemorySessionStore, SessionId: string) => {
      const row = (await store.restore(SessionId))!;
      return { State: row.State, tenant: row.Data.get(TENANT_KEY), keys: [...row.Data.keys()] };
    };

    it('a change to the restored session does not reach the row', async () => {
      const { store } = await saved('k-restored');

      const restored = (await store.restore('k-restored'))!;
      restored.Data.set(TENANT_KEY, 'globex');
      restored.Data.set('Elevated', true);
      restored.State = 'pending';

      expect(await rowOf(store, 'k-restored')).to.deep.equal({ State: 'active', tenant: 'acme', keys: [TENANT_KEY, 'Ip'] });
    });

    it('a change to the saved session after save does not reach the row', async () => {
      const { store, session } = await saved('k-saved');

      session.Data.set(TENANT_KEY, 'globex');
      session.Data.delete('Ip');
      session.State = 'pending';

      expect(await rowOf(store, 'k-saved')).to.deep.equal({ State: 'active', tenant: 'acme', keys: [TENANT_KEY, 'Ip'] });
    });

    it("a change to the touched view's Data after touch does not reach the row", async () => {
      const { store } = await saved('k-touched');
      const view = new UserSession({ SessionId: 'k-touched', Subject: alice, State: 'active' });
      view.Data.set(TENANT_KEY, 'acme');

      await store.touch(view);
      view.Data.set(TENANT_KEY, 'globex');

      expect(await rowOf(store, 'k-touched')).to.deep.equal({ State: 'active', tenant: 'acme', keys: [TENANT_KEY] });
    });

    it('a change to a session listBySubject returned does not reach the row', async () => {
      const { store } = await saved('k-listed');

      const [listed] = await store.listBySubject(alice);
      listed.Data.set(TENANT_KEY, 'globex');
      listed.State = 'pending';

      expect(await rowOf(store, 'k-listed')).to.deep.equal({ State: 'active', tenant: 'acme', keys: [TENANT_KEY, 'Ip'] });
    });

    it('a Data value object keeps its identity, and a session keeps its class and fields, through save and restore', async () => {
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const cart = { items: ['book'] };
      const session = new TaggedSession({ SessionId: 'k-identity-value', Subject: alice, State: 'active' });
      session.Tag = 'kiosk';
      session.Data.set('Cart', cart);

      await store.save(session);
      const restored = (await store.restore('k-identity-value'))!;

      expect(restored).to.not.equal(session);
      expect(restored.Data).to.not.equal(session.Data);
      expect(restored.Data.get('Cart')).to.equal(cart);
      expect(restored).to.be.instanceOf(TaggedSession);
      expect((restored as TaggedSession).Tag).to.equal('kiosk');
    });
  });

  describe('touch of a pending session keeps the stored expiration', () => {
    const realNow = Settings.now;
    let now: number;

    beforeEach(() => {
      now = Date.now();
      Settings.now = () => now;
    });

    afterEach(() => {
      Settings.now = realNow;
    });

    async function pendingRow(sessionId: string): Promise<{ store: MemorySessionStore; stored: DateTime }> {
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const stored = DateTime.now().plus({ minutes: 5 });
      await store.save(new UserSession({ SessionId: sessionId, Subject: alice, State: 'pending', Expiration: stored }));
      return { store, stored };
    }

    async function expectStoredKept(store: MemorySessionStore, sessionId: string, stored: DateTime): Promise<void> {
      const after = (await store.restore(sessionId))!;
      expect(after.Expiration, 'an absent expiration would mean the pending session never expires').to.not.equal(undefined);
      expect(after.Expiration!.toMillis()).to.equal(stored.toMillis());

      now = stored.toMillis() + 1;
      expect(await store.restore(sessionId), 'the pending session must end at its stored expiration').to.equal(null);
    }

    it('a pending touch without Expiration keeps the stored expiration', async () => {
      const { store, stored } = await pendingRow('k-pending-bare');

      const view = new UserSession({ SessionId: 'k-pending-bare', Subject: alice, State: 'pending' });
      view.Data.set('Ip', '203.0.113.7');
      expect(await store.touch(view)).to.equal(false);

      expect((await store.restore('k-pending-bare'))!.Data.get('Ip')).to.equal('203.0.113.7');
      await expectStoredKept(store, 'k-pending-bare', stored);
    });

    it('a pending touch with a later Expiration keeps the stored expiration', async () => {
      const { store, stored } = await pendingRow('k-pending-later');

      const view = new UserSession({ SessionId: 'k-pending-later', Subject: alice, State: 'pending', Expiration: stored.plus({ minutes: 2 }) });
      expect(await store.touch(view)).to.equal(false);

      await expectStoredKept(store, 'k-pending-later', stored);
    });

    it('a pending touch with an earlier Expiration keeps the stored expiration', async () => {
      const { store, stored } = await pendingRow('k-pending-earlier');

      const view = new UserSession({ SessionId: 'k-pending-earlier', Subject: alice, State: 'pending', Expiration: stored.minus({ minutes: 2 }) });
      expect(await store.touch(view)).to.equal(false);

      await expectStoredKept(store, 'k-pending-earlier', stored);
    });

    it('a pending touch with an invalid DateTime keeps the stored expiration and answers false', async () => {
      const { store, stored } = await pendingRow('k-pending-invalid');

      const view = new UserSession({ SessionId: 'k-pending-invalid', Subject: alice, State: 'pending', Expiration: DateTime.invalid('unreadable') });
      expect(await store.touch(view)).to.equal(false);

      await expectStoredKept(store, 'k-pending-invalid', stored);
    });

    it('a pending touch writes nothing onto the view either', async () => {
      const { store } = await pendingRow('k-pending-view');

      const later = DateTime.now().plus({ minutes: 7 });
      const view = new UserSession({ SessionId: 'k-pending-view', Subject: alice, State: 'pending', Expiration: later });
      expect(await store.touch(view)).to.equal(false);

      expect(view.Expiration!.toMillis()).to.equal(later.toMillis());
    });

    it('an active touch still renews through SlidingExpiration', async () => {
      await withSessionConfig({ authn: { session: { service: 'MemorySessionStore', expiration: { service: 'SlidingExpiration', ttl: 30 } } } });
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const soon = DateTime.now().plus({ minutes: 1 });
      await store.save(new UserSession({ SessionId: 'k-active-sliding', Subject: alice, State: 'active', Expiration: soon }));

      const view = new UserSession({ SessionId: 'k-active-sliding', Subject: alice, State: 'active', Expiration: soon });
      view.Data.set('Ip', '203.0.113.7');
      expect(await store.touch(view)).to.equal(true);

      const after = (await store.restore('k-active-sliding'))!;
      expect(after.Expiration!.toMillis()).to.equal(now + 30 * 60_000);
      expect(after.Data.get('Ip')).to.equal('203.0.113.7');
    });

    it('an active touch still renews through SlidingCappedExpiration, up to the cap', async () => {
      await withSessionConfig({ authn: { session: { service: 'MemorySessionStore', expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 40 } } } });
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      const creation = DateTime.now().minus({ minutes: 20 });
      const soon = DateTime.now().plus({ minutes: 1 });
      await store.save(new UserSession({ SessionId: 'k-active-capped', Subject: alice, State: 'active', Creation: creation, Expiration: soon }));

      expect(await store.touch(new UserSession({ SessionId: 'k-active-capped', Subject: alice, State: 'active', Creation: creation, Expiration: soon }))).to.equal(true);

      expect((await store.restore('k-active-capped'))!.Expiration!.toMillis()).to.equal(now + 20 * 60_000);
    });
  });

  describe('touch renews the stored row: the view supplies only Data', () => {
    const minute = 60_000;
    const realNow = Settings.now;
    let t0: number;
    let now: number;

    beforeEach(() => {
      t0 = Date.now();
      now = t0;
      Settings.now = () => now;
    });

    afterEach(() => {
      Settings.now = realNow;
    });

    async function storeWith(expiration: Record<string, unknown>): Promise<MemorySessionStore> {
      await withSessionConfig({ authn: { session: { service: 'MemorySessionStore', expiration } } });
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();
      return store;
    }

    async function savedRow(store: MemorySessionStore, sessionId: string): Promise<ISession> {
      await store.save(new UserSession({ SessionId: sessionId, Subject: alice, State: 'active' }));
      return (await store.restore(sessionId))!;
    }

    const viewOf = (row: ISession, over: Partial<ISession>) => new UserSession({ ...row, ...over });

    async function expectEndsAt(store: MemorySessionStore, sessionId: string, end: number): Promise<void> {
      expect((await store.restore(sessionId))!.Expiration!.toMillis()).to.equal(end);
      now = end + minute;
      expect(await store.restore(sessionId), 'the session must end at its stored lifetime').to.equal(null);
    }

    it('absolute: a view with a later Expiration does not extend the session', async () => {
      const store = await storeWith({ service: 'AbsoluteExpiration', ttl: 60 });
      const row = await savedRow(store, 'k-abs-later');
      expect(row.Expiration!.toMillis()).to.equal(t0 + 60 * minute);

      const view = viewOf(row, { Expiration: row.Expiration!.plus({ minutes: 7 }) });
      expect(await store.touch(view)).to.equal(false);

      await expectEndsAt(store, 'k-abs-later', t0 + 60 * minute);
      expect(view.Expiration!.toMillis(), 'after a write that lands the view carries the stored instant').to.equal(t0 + 60 * minute);
    });

    it('absolute: a view with Creation and Expiration +2 h does not extend the session', async () => {
      const store = await storeWith({ service: 'AbsoluteExpiration', ttl: 60 });
      const row = await savedRow(store, 'k-abs-moved');

      expect(await store.touch(viewOf(row, { Creation: row.Creation.plus({ hours: 2 }), Expiration: row.Expiration!.plus({ hours: 2 }) }))).to.equal(false);

      await expectEndsAt(store, 'k-abs-moved', t0 + 60 * minute);
    });

    it('capped: a view with Creation +2 h does not move the cap', async () => {
      const store = await storeWith({ service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 60 });
      await savedRow(store, 'k-capped');

      for (const at of [20, 45]) {
        now = t0 + at * minute;
        const row = (await store.restore('k-capped'))!;
        expect(await store.touch(viewOf(row, { Creation: row.Creation.plus({ hours: 2 }) }))).to.equal(true);
      }

      await expectEndsAt(store, 'k-capped', t0 + 60 * minute);
    });

    it('absolute: a view with an earlier Expiration does not shorten the session', async () => {
      const store = await storeWith({ service: 'AbsoluteExpiration', ttl: 60 });
      const row = await savedRow(store, 'k-abs-earlier');

      expect(await store.touch(viewOf(row, { Expiration: row.Expiration!.minus({ minutes: 10 }) }))).to.equal(false);

      await expectEndsAt(store, 'k-abs-earlier', t0 + 60 * minute);
    });

    it('sliding still renews to now + ttl and returns true', async () => {
      const store = await storeWith({ service: 'SlidingExpiration', ttl: 30 });
      const row = await savedRow(store, 'k-sliding');
      now = t0 + 10 * minute;

      const view = viewOf(row, { Creation: row.Creation.plus({ hours: 2 }), Expiration: row.Expiration!.plus({ hours: 3 }) });
      expect(await store.touch(view)).to.equal(true);

      expect(view.Expiration!.toMillis(), 'the view carries the instant that was written').to.equal(t0 + 40 * minute);
      await expectEndsAt(store, 'k-sliding', t0 + 40 * minute);
    });

    it('touch answers true when the stored expiration changed, even if the view already carried the new instant', async () => {
      const store = await storeWith({ service: 'SlidingExpiration', ttl: 30 });
      const row = await savedRow(store, 'k-sliding-return');
      now = t0 + 10 * minute;

      expect(await store.touch(viewOf(row, { Expiration: DateTime.fromMillis(t0 + 40 * minute) }))).to.equal(true);

      await expectEndsAt(store, 'k-sliding-return', t0 + 40 * minute);
    });

    it('absolute: a row stored without an expiration is renewed to Creation + ttl', async () => {
      const store = await storeWith({ service: 'AbsoluteExpiration', ttl: 60 });
      const row = await savedRow(store, 'k-abs-none');
      // save gives a row without one its initial expiration, so only the stored row itself can lack it.
      (store as unknown as { Sessions: Map<string, ISession> }).Sessions.get('k-abs-none')!.Expiration = undefined;

      expect(await store.touch(viewOf(row, {}))).to.equal(true);

      await expectEndsAt(store, 'k-abs-none', t0 + 60 * minute);
    });
  });

  describe('touch of a view without Expiration', () => {
    it('an active touch without Expiration under AbsoluteExpiration keeps a finite end (Creation + ttl)', async () => {
      await withSessionConfig({ authn: { session: { service: 'MemorySessionStore', expiration: { service: 'AbsoluteExpiration', ttl: 60 } } } });
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();

      await store.save(new UserSession({ SessionId: 'k-abs-bare', Subject: alice, State: 'active' }));
      const restored = (await store.restore('k-abs-bare'))!;
      const end = restored.Creation.plus({ minutes: 60 });
      await store.touch(new UserSession({ ...restored, Data: new Map(restored.Data), Expiration: undefined }));

      const after = await store.restore('k-abs-bare');
      expect(after, 'the session is alive before its end').to.not.equal(null);
      expect(after!.Expiration, 'an absent expiration would mean the session never expires').to.not.equal(undefined);
      expect(Math.abs(after!.Expiration!.toMillis() - end.toMillis())).to.be.at.most(1000);
      expect(await later(61, () => store.restore('k-abs-bare')), 'the session is gone after Creation + ttl').to.equal(null);
    });

    it('a never-expiring strategy still renews to no expiration', async () => {
      await withSessionConfig({ authn: { session: { service: 'MemorySessionStore', expiration: { service: NeverExpiration.name, ttl: 60 } } } }, [NeverExpiration]);
      const store = await DI.resolve(MemorySessionStore);
      await store.truncate();

      await store.save(new UserSession({ SessionId: 'k-never', Subject: alice, State: 'active' }));
      const restored = (await store.restore('k-never'))!;
      expect(restored.Expiration).to.equal(undefined);
      const view = new UserSession({ ...restored, Data: new Map(restored.Data), Expiration: undefined });
      view.Data.set('Ip', '203.0.113.4');
      await store.touch(view);

      const after = (await store.restore('k-never'))!;
      expect(after.Expiration).to.equal(undefined);
      expect(after.Data.get('Ip')).to.equal('203.0.113.4');
      expect(await later(60 * 24 * 365, () => store.restore('k-never')), 'a row without an expiration never expires').to.not.equal(null);
    });
  });
});
