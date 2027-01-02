import { DI, Injectable } from '@spinajs/di';
import { expect } from 'chai';
import { DateTime, Settings } from 'luxon';
import { SessionExpirationProvider } from '../src/contracts.js';
import { MemorySessionStore, UserSession } from '../src/index.js';
import { disposeTestApps } from '@spinajs/testing';
import { alice, bootSession, rowsOf } from './support.js';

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
    await bootSession();
  });

  afterEach(disposeTestApps);

  it('drops expired rows that are never restored again once enough sessions are saved', async () => {
    const store = await DI.resolve(MemorySessionStore);
    await store.truncate();

    await store.save(new UserSession({ SessionId: 'k-abandoned', Subject: alice, State: 'active', Expiration: DateTime.now().minus({ minutes: 1 }) }));
    await store.save(new UserSession({ SessionId: 'k-live', Subject: alice, State: 'active' }));
    for (let i = 0; i < 256; i++) {
      await store.save(new UserSession({ SessionId: `k-fill-${i}`, Subject: alice, State: 'active' }));
    }

    expect(rowsOf(store).has('k-abandoned')).to.equal(false);
    expect(rowsOf(store).has('k-live')).to.equal(true);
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

    it('a change to the touched view after touch does not reach the row', async () => {
      const { store } = await saved('k-touched');
      const view = new UserSession({ SessionId: 'k-touched', Subject: alice, State: 'active' });
      view.Data.set(TENANT_KEY, 'acme');

      await store.touch(view);
      view.Data.set(TENANT_KEY, 'globex');
      view.State = 'pending';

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

  describe('touch of a session that is stored without an expiration', () => {
    it('AbsoluteExpiration gives it Creation + ttl', async () => {
      const store = await (await bootSession({ expiration: { service: 'AbsoluteExpiration', ttl: 60 } })).resolve(MemorySessionStore);
      await store.save(new UserSession({ SessionId: 'k-none', Subject: alice, State: 'active' }));
      const row = (await store.restore('k-none'))!;
      // save gives a row its initial expiration, so only the stored row itself can lack it.
      rowsOf(store).get('k-none')!.Expiration = undefined;

      expect(await store.touch(row)).to.equal(true);

      expect((await store.restore('k-none'))!.Expiration!.toMillis()).to.equal(row.Creation.plus({ minutes: 60 }).toMillis());
    });

    it('a never-expiring strategy still renews to no expiration', async () => {
      await bootSession({ expiration: { service: NeverExpiration.name, ttl: 60 } });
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
