import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { SessionHandle } from '@spinajs/authn/contracts';
import { InvalidOperation } from '@spinajs/exceptions';
import { configurationOf, disposeTestApps } from '@spinajs/testing';
import { DateTime } from 'luxon';
import { DefaultSessionIssuer, storageKeyOf } from '../src/index.js';
import type { MemorySessionStore } from '../src/index.js';
import { alice, bootIssuer, bootSession, facts, rowOf } from './support.js';

/** Seconds between issue and expiry of the pending session `h`, read from the issuer's own store. */
function pendingTtlOf(issuer: SessionIssuer, h: SessionHandle): number {
  const row = rowOf((issuer as unknown as { Store: MemorySessionStore }).Store, h)!;
  return Math.round(row.Expiration!.diff(row.Creation).as('seconds'));
}

describe('DefaultSessionIssuer lifetime', () => {
  let child: IContainer | null = null;

  afterEach(async () => {
    await child?.dispose();
    child = null;
    await disposeTestApps();
  });

  it('a child container gets its own issuer, which reads the child configuration', async () => {
    const app = await bootSession({ pendingTtlSeconds: 300 });
    const rootIssuer = await app.resolve(SessionIssuer);

    child = app.container.child();
    child.register(configurationOf({ authn: { session: { pendingTtlSeconds: 60 } } })).as(Configuration);
    await child.resolve(Configuration);
    const childIssuer = await child.resolve(SessionIssuer);

    expect(childIssuer).to.be.instanceOf(DefaultSessionIssuer);
    expect(childIssuer).to.not.equal(rootIssuer);
    expect(pendingTtlOf(childIssuer, await childIssuer.issue(alice, facts(), { pending: { steps: ['totp'] } }))).to.equal(60);
    expect(pendingTtlOf(rootIssuer, await rootIssuer.issue(alice, facts(), { pending: { steps: ['totp'] } }))).to.equal(300);
  });

  describe('an unreadable Creation ends the session instead of making it immortal', () => {
    async function issuedWithUnreadableCreation(pending: boolean, expiration?: Record<string, unknown>) {
      const { issuer, store } = await bootIssuer(expiration && { expiration });
      const h = await issuer.issue(alice, facts(), pending ? { pending: { steps: ['totp'] } } : undefined);
      rowOf(store, h)!.Creation = DateTime.invalid('test');
      return { issuer, store, h, key: storageKeyOf(h.id) };
    }

    it('the capped default: restore refuses it and the row is gone', async () => {
      const { issuer, store, h, key } = await issuedWithUnreadableCreation(false);
      expect(await issuer.restore(h.id)).to.equal(null);
      expect(await store.restore(key)).to.equal(null);
    });

    it('elevate refuses the copy and ends both rows', async () => {
      const { issuer, store, h, key } = await issuedWithUnreadableCreation(true);
      let failed: unknown;
      await issuer.elevate(h, { assurance: 'aal2' }).catch((e: unknown) => (failed = e));
      expect(failed).to.be.instanceOf(InvalidOperation);
      expect(await store.restore(key)).to.equal(null);
      expect(await store.listBySubject(alice)).to.deep.equal([]);
    });

    for (const expiration of [
      { service: 'SlidingExpiration', ttl: 30 },
      { service: 'AbsoluteExpiration', ttl: 30 },
    ]) {
      it(`${expiration.service}: restore refuses it and the row is gone, although the strategy needs no Creation to renew`, async () => {
        const { issuer, store, h, key } = await issuedWithUnreadableCreation(false, expiration);
        expect(await issuer.restore(h.id)).to.equal(null);
        expect(await store.restore(key)).to.equal(null);
        expect(await store.listBySubject(alice)).to.deep.equal([]);
      });
    }
  });
});
