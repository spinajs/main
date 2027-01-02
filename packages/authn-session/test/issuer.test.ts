import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { DI } from '@spinajs/di';
import { SessionIssuer, SessionKeys } from '@spinajs/authn/contracts';
import { InvalidOperation } from '@spinajs/exceptions';
import { DefaultSessionIssuer } from '../src/index.js';
import { MIN, alice, bob, bootIssuer, carol, facts, rowOf, useFakeClock } from './support.js';

const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');

describe('DefaultSessionIssuer', () => {
  const clock = useFakeClock();

  describe('issue and restore', () => {
    it('is registered as the SessionIssuer', async () => {
      await bootIssuer();
      expect(await DI.resolve(SessionIssuer)).to.be.instanceOf(DefaultSessionIssuer);
    });

    it('a row without readable facts signs nobody in, and its handle is an unknown session', async () => {
      const { issuer, store } = await bootIssuer();
      const active = await issuer.issue(alice, facts());
      const pending = await issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
      for (const h of [active, pending]) {
        rowOf(store, h)!.Data.set('authn:facts', { method: 'password' });
      }

      expect(await issuer.restore(active.id)).to.equal(null);
      for (const call of [() => issuer.rotate(active), () => issuer.set(active, 'k', 1), () => issuer.reissue(active, {}), () => issuer.elevate(pending, {})]) {
        const refused: unknown = await call().catch((err: unknown) => err);
        expect(refused).to.be.instanceOf(InvalidOperation).with.property('message', 'Unknown or expired session');
      }
    });

    it('stores the subject, state and creation taken in Node', async () => {
      const { issuer, store } = await bootIssuer();
      const h = await issuer.issue(alice, facts());
      const row = rowOf(store, h);

      expect({ ...row!.Subject }).to.deep.equal(alice);
      expect(row!.State).to.equal('active');
      expect(row!.Impersonator).to.equal(undefined);
      expect(row!.Creation.toMillis()).to.equal(clock.now().getTime());
    });

    it('restores identity, facts and data, and hides its own entries', async () => {
      const at = new Date(Date.now() - 5_000);
      const { issuer } = await bootIssuer();
      const h = await issuer.issue(alice, facts({ mfa: ['totp'], assurance: 'aal2', authenticatedAt: at }));
      await issuer.set(h, 'ActiveRole', 'editor');

      const r = await issuer.restore(h.id);
      expect(r).to.not.be.null;
      expect({ ...r!.identity }).to.deep.equal(alice);
      expect(r!.handle).to.deep.equal({ id: h.id, state: 'active' });
      expect(r!.facts.method).to.equal('password');
      expect(r!.facts.strategy).to.equal('local');
      expect(r!.facts.assurance).to.equal('aal2');
      expect([...r!.facts.mfa]).to.deep.equal(['totp']);
      expect(r!.facts.authenticatedAt).to.be.instanceOf(Date);
      expect(r!.facts.authenticatedAt.getTime()).to.equal(at.getTime());
      expect(r!.facts.impersonator).to.equal(undefined);
      expect(r!.data.get('ActiveRole')).to.equal('editor');
      expect([...r!.data.keys()].filter((k) => k.startsWith('authn:'))).to.deep.equal([]);
    });

    it('records facts.impersonator as the session Impersonator', async () => {
      const { issuer, store } = await bootIssuer();
      const h = await issuer.issue(carol, facts({ impersonator: { type: 'user', id: 'alice' } }));

      expect({ ...rowOf(store, h)!.Impersonator }).to.deep.equal(alice);
      const r = await issuer.restore(h.id);
      expect({ ...r!.identity }).to.deep.equal(carol);
      expect({ ...r!.facts.impersonator }).to.deep.equal({ type: 'user', id: 'alice' });
    });

    it('a sessionHandle passed in facts is ignored', async () => {
      const { issuer } = await bootIssuer();
      const h = await issuer.issue(alice, facts({ sessionHandle: 'forged' }));
      expect((await issuer.restore(h.id))!.facts.sessionHandle).to.not.equal('forged');
    });

    it('restore answers null for unknown, empty and non-string ids', async () => {
      const { issuer } = await bootIssuer();
      expect(await issuer.restore('kQ7c1d0yYcH1m3S2bA9x_w')).to.be.null;
      expect(await issuer.restore('')).to.be.null;
      expect(await issuer.restore(undefined as unknown as string)).to.be.null;
      expect(await issuer.restore({} as unknown as string)).to.be.null;
    });
  });

  describe('last use', () => {
    it('lastSeenAt follows use, written at most once a minute', async () => {
      const t0 = clock.now().getTime();
      const { issuer } = await bootIssuer();
      const h = await issuer.issue(alice, facts());

      clock.tick(30_000);
      await issuer.restore(h.id);
      expect((await issuer.list(alice))[0].lastSeenAt.getTime(), 'not rewritten within a minute').to.equal(t0);
      clock.tick(40_000);
      await issuer.restore(h.id);
      expect((await issuer.list(alice))[0].lastSeenAt.getTime()).to.equal(t0 + 70_000);
    });
  });

  describe('rotate', () => {
    it('keeps Creation and Expiration, so a rotation never resets the lifetime', async () => {
      const { issuer, store } = await bootIssuer();
      const h1 = await issuer.issue(alice, facts());
      clock.tick(10 * MIN);
      const before = rowOf(store, h1);
      const creation = before!.Creation.toMillis();
      const expiration = before!.Expiration!.toMillis();

      const h2 = await issuer.rotate(h1);
      const after = rowOf(store, h2);
      expect(after!.Creation.toMillis()).to.equal(creation);
      expect(after!.Expiration!.toMillis()).to.equal(expiration);
    });

    it('keeps the impersonator and the facts', async () => {
      const { issuer } = await bootIssuer();
      const h1 = await issuer.issue(carol, facts({ impersonator: { type: 'user', id: 'alice' }, assurance: 'aal2', mfa: ['totp'] }));
      const r = await issuer.restore((await issuer.rotate(h1)).id);
      expect({ ...r!.identity }).to.deep.equal(carol);
      expect({ ...r!.facts.impersonator }).to.deep.equal({ type: 'user', id: 'alice' });
      expect(r!.facts.assurance).to.equal('aal2');
    });

    it('refuses an unknown session', async () => {
      const { issuer } = await bootIssuer();
      let failed = false;
      try {
        await issuer.rotate({ id: 'kQ7c1d0yYcH1m3S2bA9x_w', state: 'active' });
      } catch {
        failed = true;
      }
      expect(failed).to.be.true;
    });
  });

  describe('set', () => {
    for (const key of ['authn:facts', 'authn:pending', 'authn:anything', 'Subject', 'State', 'Impersonator']) {
      it(`refuses the reserved key ${key}`, async () => {
        const { issuer } = await bootIssuer();
        const h = await issuer.issue(alice, facts());
        let failed = false;
        try {
          await issuer.set(h, key, 'x');
        } catch {
          failed = true;
        }
        expect(failed).to.be.true;
        expect((await issuer.restore(h.id))!.facts.assurance).to.equal('aal1');
      });
    }

    it('cannot raise the assurance through a forged facts entry', async () => {
      const { issuer } = await bootIssuer();
      const h = await issuer.issue(alice, facts());
      await issuer.set(h, 'facts', { assurance: 'aal2' }).catch(() => undefined);
      expect((await issuer.restore(h.id))!.facts.assurance).to.equal('aal1');
    });

    it('refuses an unknown session', async () => {
      const { issuer } = await bootIssuer();
      let failed = false;
      try {
        await issuer.set({ id: 'kQ7c1d0yYcH1m3S2bA9x_w', state: 'active' }, 'ActiveRole', 'x');
      } catch {
        failed = true;
      }
      expect(failed).to.be.true;
    });
  });

  describe('revoke', () => {
    it('A30 a password change revokes every other session, impersonations included, and keeps the current one', async () => {
      const { issuer } = await bootIssuer();
      const current = await issuer.issue(alice, facts());
      const other = await issuer.issue(alice, facts());
      const impersonation = await issuer.issue(carol, facts({ impersonator: { type: 'user', id: 'alice' } }));

      expect(await issuer.revokeAll(alice, { except: current, includeImpersonations: true })).to.equal(2);
      expect(await issuer.restore(current.id)).to.not.be.null;
      expect(await issuer.restore(other.id)).to.be.null;
      expect(await issuer.restore(impersonation.id)).to.be.null;
    });

    it('of parallel revokeHandle calls for one session exactly one answers true', async () => {
      const { issuer } = await bootIssuer();
      const h = await issuer.issue(alice, facts());
      const [{ handle }] = await issuer.list(alice);

      const answers = await Promise.all([issuer.revokeHandle(alice, handle), issuer.revokeHandle(alice, handle)]);

      expect(answers.filter((ended) => ended)).to.have.length(1);
      expect(await issuer.restore(h.id)).to.be.null;
    });

    it('revokeHandle answers false for a handle longer than 128 characters without reading the store', async () => {
      const { issuer, store } = await bootIssuer();
      await issuer.issue(alice, facts());
      let reads = 0;
      const listBySubject = store.listBySubject.bind(store);
      store.listBySubject = (...args: Parameters<typeof store.listBySubject>) => {
        reads++;
        return listBySubject(...args);
      };

      expect(await issuer.revokeHandle(alice, 'h'.repeat(129))).to.be.false;
      expect(reads).to.equal(0);
      expect(await issuer.revokeHandle(alice, 'h'.repeat(128))).to.be.false;
      expect(reads).to.equal(1);
    });
  });

  describe('list', () => {
    it('lists live active sessions with handle, times, ip, user agent and the current flag', async () => {
      const { issuer } = await bootIssuer();
      const h1 = await issuer.issue(alice, facts(), { client: { ip: '203.0.113.5', userAgent: 'kit-agent' } });
      const h2 = await issuer.issue(alice, facts());
      await issuer.issue(bob, facts());

      const rows = await issuer.list(alice, { current: h1 });
      expect(rows).to.have.length(2);
      const cur = rows.find((r) => r.current)!;
      expect(cur.handle).to.equal((await issuer.restore(h1.id))!.facts.sessionHandle);
      expect(cur.ip).to.equal('203.0.113.5');
      expect(cur.userAgent).to.equal('kit-agent');
      expect(cur.createdAt.getTime()).to.equal(clock.now().getTime());
      expect(cur.lastSeenAt).to.be.instanceOf(Date);
      const rest = rows.find((r) => !r.current)!;
      expect(rest.handle).to.equal((await issuer.restore(h2.id))!.facts.sessionHandle);
      expect(rest).to.not.have.property('current');
      for (const r of rows) {
        expect(r.handle).to.not.equal(h1.id);
        expect(r.handle).to.not.equal(sha256hex(h1.id));
      }
    });

    it('cuts a user agent at 512 characters and stores no empty address or user agent', async () => {
      const { issuer } = await bootIssuer();
      const long = await issuer.issue(alice, facts(), { client: { ip: '', userAgent: 'a'.repeat(600) } });
      const empty = await issuer.issue(alice, facts(), { client: { userAgent: '' } });

      const stored = (await issuer.restore(long.id))!.data;
      expect(stored.get(SessionKeys.UserAgent.name)).to.equal('a'.repeat(512));
      expect(stored.has(SessionKeys.Ip.name)).to.equal(false);
      expect((await issuer.restore(empty.id))!.data.has(SessionKeys.UserAgent.name)).to.equal(false);
    });

    it('includes sessions in which someone impersonates the subject, but not those the subject impersonates from', async () => {
      const { issuer } = await bootIssuer();
      const h = await issuer.issue(bob, facts({ impersonator: { type: 'user', id: 'alice' } }));
      const listed = await issuer.list(bob);
      expect(listed).to.have.length(1);
      expect(await issuer.list(alice)).to.have.length(0);

      expect(await issuer.revokeHandle(bob, listed[0].handle), 'the subject may end an impersonation of itself').to.be.true;
      expect(await issuer.restore(h.id)).to.be.null;
    });
  });
});
