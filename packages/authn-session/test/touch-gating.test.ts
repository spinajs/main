import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import type { SessionHandle } from '@spinajs/authn/contracts';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA, AbsoluteExpiration, DefaultSessionIssuer, MemorySessionStore, SessionWriteConflict, storageKeyOf } from '../src/index.js';
import { MIN, RacedStore, alice, bootIssuer, bootSession, facts, rowOf, rowsOf, useFakeClock } from './support.js';

const SECOND = 1000;

/** A store that renews with its own strategy, not with the configured one. */
class AbsoluteStore extends MemorySessionStore {
  public override async resolve(): Promise<void> {
    await super.resolve();
    this.Expiration = await DI.resolve(AbsoluteExpiration);
  }
}

describe('DefaultSessionIssuer.restore writes only when lastSeenAt or the expiry moves (PERF-1)', () => {
  const clock = useFakeClock();

  afterEach(() => sinon.restore());

  /** Restores `h` at each offset from `t0`, in order. */
  async function restoreAt(issuer: DefaultSessionIssuer, h: SessionHandle, t0: number, offsets: number[]): Promise<void> {
    for (const offset of offsets) {
      clock.set(new Date(t0 + offset));
      expect(await issuer.restore(h.id), `alive at t0+${offset / SECOND} s`).to.not.be.null;
    }
  }

  it('touchThresholdSeconds is 60 seconds by default, from the schema', async () => {
    const props = (AUTHN_SESSION_CONFIGURATION_SCHEMA as unknown as { properties: Record<string, { default?: unknown }> }).properties;
    expect(props.touchThresholdSeconds.default).to.equal(60);
    expect((await bootSession()).config.get('authn.session.touchThresholdSeconds')).to.equal(60);
  });

  it('SlidingCappedExpiration: no write within the threshold, one once both lastSeenAt and the expiry moved', async () => {
    const { issuer, store } = await bootIssuer();
    const t0 = clock.now().getTime();
    const h = await issuer.issue(alice, facts());
    const touch = sinon.spy(store, 'touch');

    await restoreAt(issuer, h, t0, [1 * SECOND, 10 * SECOND, 59 * SECOND]);
    expect(touch.callCount, 'no write before the threshold').to.equal(0);
    expect(rowOf(store, h)!.Expiration!.toMillis(), 'the expiry has not moved').to.equal(t0 + 30 * MIN);

    await restoreAt(issuer, h, t0, [61 * SECOND]);
    expect(touch.callCount).to.equal(1);
    expect(rowOf(store, h)!.Expiration!.toMillis()).to.equal(t0 + 61 * SECOND + 30 * MIN);
    expect((await issuer.list(alice))[0].lastSeenAt.getTime()).to.equal(t0 + 61 * SECOND);
  });

  it('AbsoluteExpiration: the expiry never moves, so one write per lastSeenAt window and none in between', async () => {
    const { issuer, store } = await bootIssuer({ expiration: { service: 'AbsoluteExpiration' } });
    const t0 = clock.now().getTime();
    const h = await issuer.issue(alice, facts());
    const expiry = rowOf(store, h)!.Expiration!.toMillis();
    const touch = sinon.spy(store, 'touch');

    await restoreAt(issuer, h, t0, [1 * SECOND, 30 * SECOND, 59 * SECOND]);
    expect(touch.callCount, 'first window').to.equal(0);
    await restoreAt(issuer, h, t0, [61 * SECOND]);
    expect(touch.callCount, 'lastSeenAt moved').to.equal(1);
    await restoreAt(issuer, h, t0, [62 * SECOND, 100 * SECOND, 120 * SECOND]);
    expect(touch.callCount, 'second window').to.equal(1);
    await restoreAt(issuer, h, t0, [121 * SECOND]);
    expect(touch.callCount, 'lastSeenAt moved again').to.equal(2);
    expect(rowOf(store, h)!.Expiration!.toMillis(), 'the absolute expiry never moves').to.equal(expiry);
    expect((await issuer.list(alice))[0].lastSeenAt.getTime()).to.equal(t0 + 121 * SECOND);
  });

  async function issuedOver<T extends MemorySessionStore>(type: Class<T>) {
    const app = await bootSession({ service: type.name }, type);
    const issuer = await app.resolve(DefaultSessionIssuer);
    return { issuer, store: await app.resolve(type), h: await issuer.issue(alice, facts()) };
  }

  it('a store with its own strategy decides whether the expiry moves', async () => {
    const t0 = clock.now().getTime();
    const { issuer, store, h } = await issuedOver(AbsoluteStore);
    const touch = sinon.spy(store, 'touch');

    // From 61 s on the configured strategy would move the expiry by more than the threshold on every restore.
    await restoreAt(issuer, h, t0, [61 * SECOND, 62 * SECOND, 100 * SECOND, 120 * SECOND]);

    expect(touch.callCount, 'only lastSeenAt moved').to.equal(1);
  });

  it('a restore that loses to a parallel one in the last moment of the session leaves the user signed in', async () => {
    const { issuer, store, h } = await issuedOver(RacedStore);
    clock.tick(30 * MIN - 1);
    const renewed = clock.now().getTime() + 30 * MIN;
    store.beforeWrite.push(async () => {
      await issuer.restore(h.id);
      clock.tick(1);
    });

    expect(await issuer.restore(h.id)).to.not.equal(null);
    expect((await store.restore(storageKeyOf(h.id)))!.Expiration!.toMillis()).to.equal(renewed);
  });

  it('parallel restores after the threshold write once, and none of them fails', async () => {
    const { issuer, store, h } = await issuedOver(RacedStore);
    clock.tick(61 * SECOND);

    const restored = await Promise.all(Array.from({ length: 30 }, () => issuer.restore(h.id)));

    expect(restored).to.not.include(null);
    expect(store.writes).to.equal(1);
    expect((await store.restore(storageKeyOf(h.id)))!.Expiration!.toMillis()).to.equal(clock.now().getTime() + 30 * MIN);
  });

  it('after ten lost writes a restore still answers the session, and a set throws', async () => {
    const { issuer, store, h } = await issuedOver(RacedStore);
    clock.tick(61 * SECOND);
    const row = (await store.restore(storageKeyOf(h.id)))!;
    const loseTenTimes = () => store.beforeWrite.push(...Array.from({ length: 10 }, () => () => store.save(row)));

    loseTenTimes();
    expect(await issuer.restore(h.id)).to.not.equal(null);
    expect(store.writes, 'the renewal was skipped').to.equal(0);

    loseTenTimes();
    const error: unknown = await issuer.set(h, 'theme', 'dark').catch((e: unknown) => e);
    expect(error).to.be.instanceOf(SessionWriteConflict);
    expect((await store.restore(storageKeyOf(h.id)))!.Data.has('theme')).to.equal(false);
  });

  it('a pending session is never touched', async () => {
    const { issuer, store } = await bootIssuer();
    const t0 = clock.now().getTime();
    const pd = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
    const touch = sinon.spy(store, 'touch');

    await restoreAt(issuer, pd, t0, [1 * SECOND, 61 * SECOND, 121 * SECOND, 250 * SECOND]);
    expect(touch.callCount).to.equal(0);
  });

  it('a session that was not written expires at its stored deadline and its row is deleted', async () => {
    const { issuer, store } = await bootIssuer();
    const t0 = clock.now().getTime();
    const h = await issuer.issue(alice, facts());

    await restoreAt(issuer, h, t0, [1 * SECOND, 59 * SECOND]);
    clock.set(new Date(t0 + 30 * MIN + SECOND));
    expect(await issuer.restore(h.id)).to.be.null;
    expect(rowsOf(store).has(storageKeyOf(h.id))).to.equal(false);
  });

  it('an expired row the store hands back is still deleted by restore', async () => {
    const { issuer, store } = await bootIssuer();
    const h = await issuer.issue(alice, facts());
    const row = rowOf(store, h)!;
    clock.tick(31 * MIN);
    // A store that missed the expiry: the issuer judges the row itself.
    sinon.stub(store, 'restore').resolves(row);
    const del = sinon.spy(store, 'delete');

    expect(await issuer.restore(h.id)).to.be.null;
    expect(del.calledWith(storageKeyOf(h.id))).to.equal(true);
    expect(rowsOf(store).has(storageKeyOf(h.id))).to.equal(false);
  });
});
