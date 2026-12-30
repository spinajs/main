import { expect } from 'chai';
import { randomBytes } from 'node:crypto';
import { DateTime, Settings } from 'luxon';
import { InvalidArgument } from '@spinajs/exceptions';
import type { IdentityRef } from '@spinajs/authn/contracts';
import type { ISession, SessionProvider } from '../contracts.js';

/**
 * Expiration strategy config passed to the provider factory. Mirrors the shape
 * of `authn.session.expiration`.
 */
export interface IConformanceExpiration {
  service: 'AbsoluteExpiration' | 'SlidingExpiration' | 'SlidingCappedExpiration';
  ttl: number;
  maxLifetime?: number;
}

/**
 * Factory that produces a ready-to-use provider bound to the given expiration
 * strategy config. Called once per behavior so tests stay isolated.
 */
export type SessionProviderFactory = (expiration: IConformanceExpiration) => Promise<SessionProvider>;

/** What only the author of a store can do to its storage. The cases that need a missing one do not run. */
export interface SessionProviderConformanceOptions {
  /** By label: makes the stored row of a session unreadable, past the provider; its `Subject` stays readable. */
  damage?: Record<string, (sessionId: string) => unknown>;
  /**
   * For a store whose `touch` reads and writes in two steps: runs `between[n]` in round n of the next `touch`, after its
   * read and before its write. The functions call `provider` themselves; what they send to the storage is no round.
   */
  interleave?: (provider: SessionProvider, between: (() => Promise<unknown>)[]) => unknown;
}

const SLIDING: IConformanceExpiration = { service: 'SlidingExpiration', ttl: 60 };
const ABSOLUTE: IConformanceExpiration = { service: 'AbsoluteExpiration', ttl: 60 };
const CAPPED: IConformanceExpiration = { service: 'SlidingCappedExpiration', ttl: 60, maxLifetime: 120 };

const userRef = (id: string): IdentityRef => ({ type: 'user', id });

/** A storage key shaped like the issuer's: sha256 hex. */
const storageKey = () => randomBytes(32).toString('hex');

function makeSession(over: Partial<ISession> = {}): ISession {
  return {
    SessionId: storageKey(),
    Subject: userRef('u-1'),
    State: 'active',
    Creation: DateTime.now(),
    Expiration: undefined,
    Data: new Map<string, unknown>(),
    ...over,
  };
}

function closeTo(actual: DateTime | undefined, expected: DateTime, toleranceMs = 3000) {
  expect(actual, 'expiration should be defined').to.not.equal(undefined);
  const diff = Math.abs(actual!.toMillis() - expected.toMillis());
  expect(diff, `expected ${actual!.toISO()} within ${toleranceMs}ms of ${expected.toISO()}`).to.be.lessThan(toleranceMs);
}

/** Runs `run` with the clock `minutes` ahead. */
async function later<T>(minutes: number, run: () => Promise<T>): Promise<T> {
  const now = Settings.now;
  const at = Date.now() + minutes * 60_000;
  Settings.now = () => at;
  try {
    return await run();
  } finally {
    Settings.now = now;
  }
}

const ids = (list: ISession[]) => list.map((s) => s.SessionId).sort();

/**
 * The `SessionProvider` contract as a mocha suite; call it inside or outside a `describe`.
 *
 * @param makeProvider - builds a provider bound to a given expiration strategy
 */
export function runSessionProviderConformance(makeProvider: SessionProviderFactory, options: SessionProviderConformanceOptions = {}): void {
  describe('SessionProvider conformance', suite);

  function suite(this: Mocha.Suite): void {
    this.timeout(15000);

    async function saved(over: Partial<ISession> = {}, expiration = SLIDING): Promise<{ provider: SessionProvider; read: () => Promise<ISession>; id: string }> {
      const provider = await makeProvider(expiration);
      await provider.truncate();
      const session = makeSession({ Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map<string, unknown>([['theme', 'Dark']]), ...over });
      await provider.save(session);
      return { provider, id: session.SessionId, read: async () => (await provider.restore(session.SessionId))! };
    }

    describe('save / restore round-trip', () => {
      it('round-trips SessionId, Subject, Impersonator, State and Data value types (string, number, boolean, DateTime)', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const when = DateTime.fromISO('2026-03-04T05:06:07.000Z');
        const session = makeSession({ Subject: userRef('u-42'), Impersonator: userRef('u-7') });
        session.Data.set('count', 7);
        session.Data.set('flag', true);
        session.Data.set('label', 'x');
        session.Data.set('when', when);

        await provider.save(session);
        const restored = await provider.restore(session.SessionId);

        expect(restored, 'session should restore').to.not.equal(null);
        expect(restored!.SessionId).to.equal(session.SessionId);
        expect({ ...restored!.Subject }).to.deep.equal(userRef('u-42'));
        expect({ ...restored!.Impersonator }).to.deep.equal(userRef('u-7'));
        expect(restored!.State).to.equal('active');
        expect(restored!.Data.get('count')).to.equal(7);
        expect(restored!.Data.get('flag')).to.equal(true);
        expect(restored!.Data.get('label')).to.equal('x');
        expect(DateTime.isDateTime(restored!.Data.get('when')), '`when` should round-trip as a DateTime').to.equal(true);
        expect((restored!.Data.get('when') as DateTime).toMillis()).to.equal(when.toMillis());
      });

      it('round-trips a pending session with no impersonator', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const session = makeSession({ State: 'pending', Expiration: DateTime.now().plus({ minutes: 5 }) });
        await provider.save(session);
        const restored = await provider.restore(session.SessionId);

        expect(restored!.State).to.equal('pending');
        expect(restored!.Impersonator).to.equal(undefined);
      });

      it('restore returns null for a missing session', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const restored = await provider.restore('does-not-exist');
        expect(restored).to.equal(null);
      });

      it('restore returns null for an expired session', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const session = makeSession({ Expiration: DateTime.now().minus({ hours: 1 }) });
        await provider.save(session);

        const restored = await provider.restore(session.SessionId);
        expect(restored).to.equal(null);
      });

      it('save persists Expiration verbatim — does not recompute an already-set expiry', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        // A fixed, far-future expiry. Under sliding, a buggy store would reset
        // it to now + ttl on save. It must be preserved exactly.
        const fixed = DateTime.fromISO('2030-01-01T00:00:00.000Z');
        const session = makeSession({ Expiration: fixed });

        await provider.save(session);
        const restored = await provider.restore(session.SessionId);

        expect(restored).to.not.equal(null);
        expect(restored!.Expiration!.toMillis()).to.equal(fixed.toMillis());
      });

      it('save refuses a pending session without its own expiration', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        let failed = false;
        try {
          await provider.save(makeSession({ State: 'pending' }));
        } catch {
          failed = true;
        }
        expect(failed, 'a pending session must not get the active TTL').to.equal(true);
      });
    });

    describe('delete / deleteBySubject / listBySubject / truncate', () => {
      it('delete removes a single session', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const session = makeSession();
        await provider.save(session);
        expect(await provider.delete(session.SessionId)).to.eq(true);

        expect(await provider.restore(session.SessionId)).to.equal(null);
        expect(await provider.delete(session.SessionId), 'a second delete removes nothing').to.eq(false);
      });

      it('of parallel deletes of one session exactly one reports the removal', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const session = makeSession();
        await provider.save(session);
        const results = await Promise.all([provider.delete(session.SessionId), provider.delete(session.SessionId), provider.delete(session.SessionId)]);

        expect(results.filter((r) => r)).to.have.length(1);
      });

      it('deleteBySubject removes all sessions for a subject and returns the count', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const a1 = makeSession({ Subject: userRef('u-1') });
        const a2 = makeSession({ Subject: userRef('u-1') });
        const b1 = makeSession({ Subject: userRef('u-2') });
        const svc = makeSession({ Subject: { type: 'service', id: 'u-1' } });
        await provider.save(a1);
        await provider.save(a2);
        await provider.save(b1);
        await provider.save(svc);

        expect(await provider.deleteBySubject(userRef('u-1'))).to.equal(2);

        expect(await provider.restore(a1.SessionId)).to.equal(null);
        expect(await provider.restore(a2.SessionId)).to.equal(null);
        expect(await provider.restore(b1.SessionId), 'other subjects untouched').to.not.equal(null);
        expect(await provider.restore(svc.SessionId), 'the subject type is part of the match').to.not.equal(null);
      });

      it('deleteBySubject keeps the session named by except', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const keep = makeSession();
        const drop = makeSession();
        await provider.save(keep);
        await provider.save(drop);

        expect(await provider.deleteBySubject(userRef('u-1'), { except: keep.SessionId })).to.equal(1);
        expect(await provider.restore(keep.SessionId)).to.not.equal(null);
        expect(await provider.restore(drop.SessionId)).to.equal(null);
      });

      it('SR-06 deleteBySubject with includeImpersonations ends sessions the subject impersonates from', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const own = makeSession({ Subject: userRef('admin') });
        const impersonation = makeSession({ Subject: userRef('victim'), Impersonator: userRef('admin') });
        const victimOwn = makeSession({ Subject: userRef('victim') });
        await provider.save(own);
        await provider.save(impersonation);
        await provider.save(victimOwn);

        expect(await provider.deleteBySubject(userRef('admin')), 'a plain delete keeps the impersonation').to.equal(1);
        expect(await provider.restore(impersonation.SessionId)).to.not.equal(null);

        expect(await provider.deleteBySubject(userRef('admin'), { includeImpersonations: true })).to.equal(1);
        expect(await provider.restore(impersonation.SessionId), 'revoking the impersonator ends the impersonation').to.equal(null);
        expect(await provider.restore(victimOwn.SessionId), "the target's own session stays").to.not.equal(null);
      });

      it("listBySubject returns only that subject's live sessions and excludes expired ones", async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const live1 = makeSession({ Subject: userRef('u-5') });
        const live2 = makeSession({ Subject: userRef('u-5') });
        const expired = makeSession({ Subject: userRef('u-5'), Expiration: DateTime.now().minus({ minutes: 1 }) });
        const other = makeSession({ Subject: userRef('u-6') });
        await provider.save(live1);
        await provider.save(live2);
        await provider.save(expired);
        await provider.save(other);

        expect(ids(await provider.listBySubject(userRef('u-5')))).to.deep.equal([live1.SessionId, live2.SessionId].sort());
      });

      it('listBySubject includes sessions the subject impersonates from only on request', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const own = makeSession({ Subject: userRef('admin') });
        const impersonation = makeSession({ Subject: userRef('victim'), Impersonator: userRef('admin') });
        await provider.save(own);
        await provider.save(impersonation);

        expect(ids(await provider.listBySubject(userRef('admin')))).to.deep.equal([own.SessionId]);
        expect(ids(await provider.listBySubject(userRef('admin'), { includeImpersonations: true }))).to.deep.equal([own.SessionId, impersonation.SessionId].sort());
        expect(ids(await provider.listBySubject(userRef('victim'))), 'the target sees the impersonation as its own').to.deep.equal([impersonation.SessionId]);
      });

      it('deleteBySubject with except and includeImpersonations ends the rest, impersonations included', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const current = makeSession({ Subject: userRef('admin') });
        const other = makeSession({ Subject: userRef('admin') });
        const impersonation = makeSession({ Subject: userRef('victim'), Impersonator: userRef('admin') });
        await provider.save(current);
        await provider.save(other);
        await provider.save(impersonation);

        expect(await provider.deleteBySubject(userRef('admin'), { except: current.SessionId, includeImpersonations: true })).to.equal(2);
        expect(await provider.restore(current.SessionId)).to.not.equal(null);
        expect(await provider.restore(other.SessionId)).to.equal(null);
        expect(await provider.restore(impersonation.SessionId)).to.equal(null);
      });

      it('listBySubject with includeImpersonations leaves out an expired impersonation', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const live = makeSession({ Subject: userRef('victim'), Impersonator: userRef('admin') });
        const expired = makeSession({ Subject: userRef('victim'), Impersonator: userRef('admin'), Expiration: DateTime.now().minus({ minutes: 1 }) });
        await provider.save(live);
        await provider.save(expired);

        expect(ids(await provider.listBySubject(userRef('admin'), { includeImpersonations: true }))).to.deep.equal([live.SessionId]);
      });

      it('truncate clears all sessions', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        await provider.save(makeSession({ Subject: userRef('u-1') }));
        await provider.save(makeSession({ Subject: userRef('u-2') }));

        await provider.truncate();

        expect(await provider.listBySubject(userRef('u-1'))).to.have.length(0);
        expect(await provider.listBySubject(userRef('u-2'))).to.have.length(0);
      });

      it('deleteByTenant removes the sessions bound to the tenant, and no session of another tenant or of none', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const a1 = makeSession({ Tenant: 'acme' });
        const a2 = makeSession({ Subject: userRef('u-2'), Tenant: 'acme' });
        const other = makeSession({ Tenant: 'globex' });
        const siblings = [makeSession({ Tenant: 'acme2' }), makeSession({ Tenant: 'acme_' })];
        const none = makeSession();
        const expired = makeSession({ Tenant: 'acme', Expiration: DateTime.now().minus({ minutes: 1 }) });
        for (const s of [a1, a2, other, ...siblings, none, expired]) await provider.save(s);

        expect(await provider.deleteByTenant('acme'), 'live rows only are counted').to.equal(2);

        expect(await provider.restore(a1.SessionId)).to.equal(null);
        expect(await provider.restore(a2.SessionId)).to.equal(null);
        expect(await provider.restore(other.SessionId)).to.not.equal(null);
        for (const s of siblings) expect(await provider.restore(s.SessionId), s.Tenant).to.not.equal(null);
        expect(await provider.restore(none.SessionId)).to.not.equal(null);
        expect(await provider.deleteByTenant('acme')).to.equal(0);
      });

      for (const method of ['deleteByExternalKey', 'deleteByTenant'] as const) {
        it(`${method} refuses a value that is not text, and deletes nothing`, async () => {
          const provider = await makeProvider(SLIDING);
          await provider.truncate();
          const none = makeSession();
          await provider.save(none);

          for (const value of [null, undefined] as unknown as string[]) {
            const refused: unknown = await provider[method](value).then(
              () => undefined,
              (err: unknown) => err,
            );
            expect(refused, String(value)).to.be.instanceOf(InvalidArgument);
          }
          expect(await provider.restore(none.SessionId)).to.not.equal(null);
        });
      }

      const REVOCATIONS: [string, Partial<ISession>, (provider: SessionProvider) => Promise<number>][] = [
        ['deleteBySubject', { Subject: userRef('u-ended') }, (provider) => provider.deleteBySubject(userRef('u-ended'))],
        ['deleteByExternalKey', { ExternalKey: 'ek-ended' }, (provider) => provider.deleteByExternalKey('ek-ended')],
        ['deleteByTenant', { Tenant: 'ended' }, (provider) => provider.deleteByTenant('ended')],
      ];
      for (const [method, match, revoke] of REVOCATIONS) {
        it(`${method} deletes the expired sessions too, counts the live ones only, and leaves the others`, async () => {
          const provider = await makeProvider(SLIDING);
          await provider.truncate();
          const live = makeSession(match);
          const expired = makeSession({ ...match, Expiration: DateTime.now().minus({ minutes: 1 }) });
          const other = makeSession();
          for (const s of [live, expired, other]) await provider.save(s);

          expect(await revoke(provider)).to.equal(1);

          expect(await provider.restore(live.SessionId)).to.equal(null);
          expect(await provider.delete(expired.SessionId), 'the expired row is gone').to.equal(false);
          expect(await provider.restore(other.SessionId)).to.not.equal(null);
        });
      }

      it('round-trips the tenant of a session', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();
        const bound = makeSession({ Tenant: 'acme' });
        await provider.save(bound);
        expect((await provider.restore(bound.SessionId))?.Tenant).to.equal('acme');
      });
    });

    describe('touch — expiration renewal per strategy', () => {
      it('sliding: extends expiration and returns true', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const old = DateTime.now().plus({ seconds: 30 });
        const session = makeSession({ Expiration: old });
        await provider.save(session);

        const changed = await provider.touch(session);

        expect(changed, 'sliding touch should report a change').to.equal(true);
        const restored = await provider.restore(session.SessionId);
        closeTo(restored!.Expiration, DateTime.now().plus({ minutes: 60 }));
        expect(restored!.Expiration!.toMillis()).to.be.greaterThan(old.toMillis());
        expect(session.Expiration!.toMillis(), 'the view carries the written instant').to.equal(restored!.Expiration!.toMillis());
      });

      it('absolute: no-ops, does not write, returns false', async () => {
        const provider = await makeProvider(ABSOLUTE);
        await provider.truncate();

        const fixed = DateTime.now().plus({ minutes: 60 });
        const session = makeSession({ Expiration: fixed });
        await provider.save(session);

        const changed = await provider.touch(session);

        expect(changed, 'absolute touch should report no change').to.equal(false);
        const restored = await provider.restore(session.SessionId);
        expect(restored!.Expiration!.toMillis()).to.equal(fixed.toMillis());
      });

      it('absolute: a touch of a view without Expiration never makes the session immortal', async () => {
        const provider = await makeProvider(ABSOLUTE);
        await provider.truncate();

        const session = makeSession();
        await provider.save(session);
        const restored = (await provider.restore(session.SessionId))!;
        // A view rebuilt without its expiration; the return of touch is not the subject here.
        await provider.touch({ ...restored, Data: new Map(restored.Data), Expiration: undefined });

        const after = await provider.restore(session.SessionId);
        expect(after, 'the session is alive before its end').to.not.equal(null);
        closeTo(after!.Expiration, restored.Creation.plus({ minutes: 60 }));
        expect(await later(61, () => provider.restore(session.SessionId)), 'the session is gone after Creation + ttl').to.equal(null);
      });

      it('capped: clamps the renewed expiration to Creation + maxLifetime', async () => {
        const provider = await makeProvider(CAPPED);
        await provider.truncate();

        // Created 119 min ago; cap = Creation + 120min = now + 1min.
        // Slide = now + 60min would exceed the cap and must be clamped.
        const creation = DateTime.now().minus({ minutes: 119 });
        const session = makeSession({ Creation: creation, Expiration: DateTime.now().plus({ seconds: 30 }) });
        await provider.save(session);

        const changed = await provider.touch(session);

        expect(changed).to.equal(true);
        const restored = await provider.restore(session.SessionId);
        closeTo(restored!.Expiration, creation.plus({ minutes: 120 }));
      });

      it('SR-07 touch never extends a pending session', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const fixed = DateTime.now().plus({ minutes: 5 });
        const session = makeSession({ State: 'pending', Expiration: fixed });
        await provider.save(session);

        expect(await provider.touch(session)).to.equal(false);
        const restored = await provider.restore(session.SessionId);
        expect(restored!.Expiration!.toMillis()).to.equal(fixed.toMillis());
      });

      it('SR-07 touch writes the Data of a pending session and keeps its expiration (the issuer sets pending rows through touch)', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const fixed = DateTime.now().plus({ minutes: 5 });
        const session = makeSession({ State: 'pending', Expiration: fixed });
        await provider.save(session);
        const restored = await provider.restore(session.SessionId);
        restored!.Data.set('Ip', '203.0.113.7');

        expect(await provider.touch(restored!)).to.equal(false);
        const after = (await provider.restore(session.SessionId))!;
        expect(after.Data.get('Ip')).to.equal('203.0.113.7');
        expect(after.Expiration!.toMillis()).to.equal(fixed.toMillis());
        expect(after.State).to.equal('pending');
      });

      it('SR-session absolute timeout: capped: the initial expiration of an old session stops at Creation + maxLifetime', async () => {
        const provider = await makeProvider(CAPPED);
        await provider.truncate();

        const creation = DateTime.now().minus({ minutes: 119 });
        const session = makeSession({ Creation: creation });
        await provider.save(session);

        closeTo((await provider.restore(session.SessionId))!.Expiration, creation.plus({ minutes: 120 }));
      });

      it('SR-session revocation: touch never extends a row that has already expired', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const past = DateTime.now().minus({ seconds: 1 });
        const session = makeSession({ Expiration: past });
        await provider.save(session);

        for (const only of [undefined, 'seen']) {
          expect(await provider.touch(makeSession({ SessionId: session.SessionId, Expiration: past, Data: new Map([['seen', 1]]) }), only)).to.equal(false);
        }
        expect(await provider.restore(session.SessionId)).to.equal(null);
      });

      it('SR-session revocation: touch never revives a deleted session', async () => {
        const provider = await makeProvider(SLIDING);
        await provider.truncate();

        const session = makeSession({ Expiration: DateTime.now().plus({ minutes: 5 }) });
        await provider.save(session);
        const restored = await provider.restore(session.SessionId);
        await provider.delete(session.SessionId);

        expect(await provider.touch(restored!)).to.equal(false);
        expect(await provider.restore(session.SessionId), 'a logout or ban between read and touch stays in force').to.equal(null);
      });

      it('touch of a view whose Creation is not a valid instant never leaves the session live past its strategy end, under every strategy', async () => {
        for (const expiration of [SLIDING, ABSOLUTE, CAPPED]) {
          const provider = await makeProvider(expiration);
          await provider.truncate();

          const subject = userRef('u-unreadable-creation');
          const session = makeSession({ Subject: subject });
          await provider.save(session);
          await provider.touch(makeSession({ SessionId: session.SessionId, Subject: subject, Creation: DateTime.invalid('test'), Expiration: session.Expiration }));

          // Every strategy of this kit ends a session within 60 minutes; "never" or a later end would still be live here.
          await later(61, async () => {
            expect(await provider.restore(session.SessionId), `${expiration.service}: restore`).to.equal(null);
            expect(await provider.listBySubject(subject), `${expiration.service}: listBySubject`).to.have.length(0);
          });
        }
      });

      it('touch writes the Data of the row, also when the expiration does not change (the issuer updates rows only through touch)', async () => {
        const provider = await makeProvider(ABSOLUTE);
        await provider.truncate();

        const session = makeSession();
        await provider.save(session);
        const restored = await provider.restore(session.SessionId);
        restored!.Data.set('ActiveRole', 'editor');

        expect(await provider.touch(restored!)).to.equal(false);
        expect((await provider.restore(session.SessionId))!.Data.get('ActiveRole')).to.equal('editor');
      });
    });

    describe('touch — the view supplies only Data', () => {
      const VIEWS: [string, (row: ISession) => Partial<ISession>][] = [
        ['a later Expiration', (row) => ({ Expiration: row.Expiration!.plus({ minutes: 7 }) })],
        ['an earlier Expiration', (row) => ({ Expiration: row.Expiration!.minus({ minutes: 2 }) })],
        ['no Expiration', () => ({ Expiration: undefined })],
        ['Creation and Expiration two hours later', (row) => ({ Creation: row.Creation.plus({ hours: 2 }), Expiration: row.Expiration!.plus({ hours: 2 }) })],
      ];
      for (const [State, expiration] of [['active', ABSOLUTE], ['pending', SLIDING]] as const) {
        for (const [name, change] of VIEWS) {
          it(`${State}, ${expiration.service}: a view with ${name} does not move the end of the session`, async () => {
            const { provider, read } = await saved({ State }, expiration);
            const row = await read();
            const passed = change(row).Expiration;
            const view: ISession = { ...row, ...change(row), Data: new Map([['ip', '203.0.113.7']]) };

            expect(await provider.touch(view)).to.equal(false);

            const after = await read();
            expect(after.Expiration!.toMillis()).to.equal(row.Expiration!.toMillis());
            expect([...after.Data]).to.deep.equal([['ip', '203.0.113.7']]);
            expect(await later(6, read)).to.equal(null);
            const written = State === 'active' ? row.Expiration : passed;
            expect(view.Expiration?.toMillis(), 'an active view gets the stored end, a pending one stays as passed').to.equal(written?.toMillis());
          });
        }
      }

      it('capped: a view with a later Creation does not move the cap', async () => {
        const { provider, read } = await saved({ Expiration: undefined }, CAPPED);
        const row = await read();

        for (const minutes of [50, 100]) {
          expect(await later(minutes, () => provider.touch({ ...row, Creation: row.Creation.plus({ hours: 2 }) }))).to.equal(true);
        }

        expect((await read()).Expiration!.toMillis()).to.equal(row.Creation.plus({ minutes: 120 }).toMillis());
      });
    });

    describe('touch(view, only) — the stored row supplies every other entry', () => {
      it('keeps a value another request stored since the caller read the session, and still renews', async () => {
        const { provider, read } = await saved();
        const stale = await read();
        const other = await read();
        // A change of case only: a comparison that folds case takes it for no change.
        other.Data.set('theme', 'dark').set('cart', 7);
        await provider.touch(other);
        stale.Data.set('seen', 1);

        await provider.touch(stale, 'seen');

        const after = await read();
        expect([...after.Data].sort()).to.deep.equal([
          ['cart', 7],
          ['seen', 1],
          ['theme', 'dark'],
        ]);
        closeTo(after.Expiration, DateTime.now().plus({ minutes: 60 }));
      });

      it('renews a session whose Data is long, nested and not ASCII', async () => {
        const profile = { b: 1.1, a: { z: [1, { deep: 'żółć 🙂' }], y: null }, padded: 'ends with spaces   ' };
        const { provider, read } = await saved({ Data: new Map<string, unknown>([['profile', profile], ['long', 'ż🙂'.repeat(5000)]]) });
        const view = await read();
        view.Data.set('seen', 1);

        expect(await provider.touch(view, 'seen'), 'the expiration changed').to.equal(true);

        const after = await read();
        expect(after.Data.get('seen')).to.equal(1);
        expect(after.Data.get('profile')).to.deep.equal(profile);
        expect(after.Data.get('long')).to.equal('ż🙂'.repeat(5000));
      });

      it('writes only the entry it names, also into a pending session, whose expiration stays', async () => {
        const fixed = DateTime.now().plus({ minutes: 5 });
        const { provider, read } = await saved({ State: 'pending', Expiration: fixed });
        const view = await read();
        view.Data.set('theme', 'changed').set('ip', '203.0.113.7');

        expect(await provider.touch(view, 'ip')).to.equal(false);

        const after = await read();
        expect(after.Data.get('theme')).to.equal('Dark');
        expect(after.Data.get('ip')).to.equal('203.0.113.7');
        expect(after.Expiration!.toMillis()).to.equal(fixed.toMillis());
      });

      it('SR-session revocation: never revives a deleted session and never writes one stored in another State', async () => {
        const { provider, read, id } = await saved({ State: 'pending' });
        const view = await read();
        view.Data.set('seen', 1);
        for (const only of [undefined, 'seen']) {
          expect(await provider.touch({ ...view, State: 'active' }, only), 'an active view of a pending row').to.equal(false);
          const after = await read();
          expect([after.State, after.Data.has('seen'), after.Expiration!.toMillis()]).to.deep.equal(['pending', false, view.Expiration!.toMillis()]);
        }

        await provider.delete(id);
        expect(await provider.touch(view, 'seen'), 'a deleted row').to.equal(false);
        expect(await provider.restore(id)).to.equal(null);
      });

      it('parallel writes of different entries all stay; of parallel writes of one entry one stays', async () => {
        const { provider, read } = await saved();
        const views = await Promise.all(Array.from({ length: 8 }, () => read()));
        await Promise.all(views.map((view, i) => provider.touch({ ...view, Data: new Map(view.Data).set(`k${i}`, i) }, `k${i}`)));
        const after = await read();
        expect(views.map((_view, i) => after.Data.get(`k${i}`))).to.deep.equal(views.map((_view, i) => i));

        const renewals = Array.from({ length: 30 }, (_value, i) => provider.touch({ ...after, Data: new Map(after.Data).set('same', i) }, 'same'));
        await Promise.all([...renewals, provider.touch({ ...after, Data: new Map(after.Data).set('theme', 'light') }, 'theme')]);
        const last = await read();
        expect(last.Data.get('same')).to.be.within(0, 29);
        expect(last.Data.get('theme')).to.equal('light');
        expect(last.Data.get('k7')).to.equal(7);
      });
    });

    const { damage, interleave } = options;

    if (damage) {
      describe('a stored row that cannot be read', () => {
        for (const [label, change] of Object.entries(damage)) {
          it(`${label}: reads as no session, is kept by every read, and ends with a revocation of its subject`, async () => {
            const { provider, id, read } = await saved();
            const healthy = makeSession();
            const other = makeSession({ Subject: userRef('u-2') });
            const second = makeSession();
            for (const s of [healthy, other, second]) await provider.save(s);
            const view = await read();
            view.Data.set('theme', 'changed');
            for (const damaged of [id, second.SessionId]) await change(damaged);

            expect(await read(), 'restore').to.equal(null);
            for (const only of [undefined, 'theme']) {
              expect(await provider.touch(view, only), `touch ${only}`).to.equal(false);
            }
            expect(ids(await provider.listBySubject(userRef('u-1'))), 'listBySubject').to.deep.equal([healthy.SessionId]);
            expect(await provider.delete(id), 'the row was still there').to.equal(true);

            expect(await provider.deleteBySubject(userRef('u-2')), 'a revocation of somebody else').to.equal(1);
            expect(await provider.deleteBySubject(userRef('u-1')), 'live sessions only are counted').to.equal(1);
            expect(await provider.delete(second.SessionId), 'the revocation deleted the row').to.equal(false);
          });
        }
      });
    }

    if (interleave) {
      describe('touch while another request writes the same session', () => {
        /** A view that brings `seen` and `theme`, and the steps of another request. */
        const raced = async () => {
          const { provider, read } = await saved();
          const view = await read();
          view.Data.set('seen', 1).set('theme', 'light');
          const store = async (key: string, value: unknown) => {
            const row = await read();
            row.Data.set(key, value);
            await provider.save(row);
          };
          let rounds = 0;
          const race = (...steps: (() => Promise<unknown>)[]) =>
            interleave(
              provider,
              steps.map((step) => () => {
                rounds++;
                return step();
              }),
            );
          return { provider, read, view, store, race, rounds: () => rounds };
        };

        it('an entry stored between the read and the write stays, and the session is still renewed', async () => {
          const { provider, read, view, store, race, rounds } = await raced();
          await race(() => store('cart', 7));

          expect(await provider.touch(view, 'seen')).to.equal(true);

          expect(rounds()).to.equal(1);
          const after = await read();
          expect([...after.Data].sort()).to.deep.equal([
            ['cart', 7],
            ['seen', 1],
            ['theme', 'Dark'],
          ]);
          closeTo(after.Expiration, DateTime.now().plus({ minutes: 60 }));
        });

        it('a later write of the same entry stays, also when only its case changed', async () => {
          const { provider, read, view, store, race, rounds } = await raced();
          await race(() => store('theme', 'dark'));

          expect(await provider.touch(view, 'theme')).to.equal(false);

          expect(rounds()).to.equal(1);
          expect((await read()).Data.get('theme')).to.equal('dark');
        });

        it('a renewal that loses to another one leaves the session signed in: the view takes the stored end', async () => {
          const { provider, read, view, race, rounds } = await raced();
          const winner = await read();
          winner.Data.set('seen', 2);
          winner.Expiration = DateTime.now().plus({ minutes: 60 });
          await race(() => provider.save(winner));

          expect(await provider.touch(view, 'seen')).to.equal(false);

          expect(rounds()).to.equal(1);
          await later(6, async () => {
            expect(provider.isExpired(view), 'the view, which ended after 5 minutes').to.equal(false);
            expect(await read()).to.not.equal(null);
          });
        });

        const ENDINGS: [string, State: ISession['State'] | undefined, (provider: SessionProvider, row: ISession) => Promise<unknown>][] = [
          ['deleted', undefined, (provider, row) => provider.delete(row.SessionId)],
          ['revoked with its subject', undefined, (provider, row) => provider.deleteBySubject(row.Subject)],
          ['moved to another State', 'pending', (provider, row) => provider.save({ ...row, State: 'pending' })],
        ];
        for (const [name, State, end] of ENDINGS) {
          it(`SR-session revocation: a session ${name} between the read and the write is not written, also after a lost round`, async () => {
            for (const only of [undefined, 'seen']) {
              const { provider, read, view, store, race, rounds } = await raced();
              const row = await read();
              const steps = [() => end(provider, row)];
              if (only) steps.unshift(() => store('cart', 7));
              await race(...steps);

              expect(await provider.touch(view, only), `touch ${only}`).to.equal(false);

              expect(rounds()).to.equal(steps.length);
              const after = (await provider.restore(row.SessionId)) ?? undefined;
              const kept = State && row.Expiration!.toMillis();
              expect([after?.State, after?.Data.has('seen') ?? false, after?.Expiration?.toMillis()]).to.deep.equal([State, false, kept]);
              expect(view.Expiration!.toMillis(), 'the view stays as passed').to.equal(row.Expiration!.toMillis());
            }
          });
        }

        it('touch throws when another request comes first ten times, and stores nothing', async () => {
          const { provider, read, view, store, race, rounds } = await raced();
          await race(...Array.from({ length: 10 }, (_value, i) => () => store('cart', i)));

          const error: unknown = await provider.touch(view, 'seen').then(
            () => undefined,
            (err: unknown) => err,
          );

          expect(error).to.be.instanceOf(Error);
          expect(rounds()).to.equal(10);
          const after = await read();
          expect([after.Data.get('cart'), after.Data.has('seen')]).to.deep.equal([9, false]);
        });
      });
    }
  }
}
