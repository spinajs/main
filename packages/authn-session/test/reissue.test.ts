import { expect } from 'chai';
import { InvalidOperation } from '@spinajs/exceptions';
import { disposeTestApps } from '@spinajs/testing';
import { alice, beforeNextWrite, bootIssuer, facts, rowOf, rowsOf } from './support.js';

const LOGIN_AT = new Date('2026-10-21T08:00:00Z');

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  return null;
}

describe('DefaultSessionIssuer.reissue', () => {
  afterEach(disposeTestApps);

  it('sets authenticatedAt when the change names it', async () => {
    const { issuer } = await bootIssuer();
    const h = await issuer.issue(alice, facts());
    const at = new Date('2026-10-21T09:30:00Z');

    const r = await issuer.reissue(h, { authenticatedAt: at });

    const restored = (await issuer.restore(r.id))!;
    expect(restored.facts.authenticatedAt.getTime()).to.equal(at.getTime());
    expect(restored.facts.assurance, 'no assurance in the change keeps the stored one').to.equal('aal1');
  });

  it('stores mfaAt when the change names it and keeps it afterwards', async () => {
    const { issuer } = await bootIssuer();
    const h = await issuer.issue(alice, facts());
    expect((await issuer.restore(h.id))!.facts, 'no step was answered').to.not.have.property('mfaAt');
    const at = new Date('2026-10-21T09:30:00Z');

    const up = await issuer.reissue(h, { assurance: 'aal2', mfa: ['totp'], mfaAt: at });
    const later = await issuer.reissue(up, { authenticatedAt: new Date('2026-10-21T10:30:00Z') });

    const restored = (await issuer.restore(later.id))!.facts;
    expect(restored.mfaAt?.getTime()).to.equal(at.getTime());
  });

  it('a session stored at aal2 before mfaAt existed has none', async () => {
    const { issuer } = await bootIssuer();
    const h = await issuer.issue(alice, facts({ assurance: 'aal2', mfa: ['totp'] }));
    expect((await issuer.restore(h.id))!.facts).to.not.have.property('mfaAt');
    expect((await issuer.restore((await issuer.rotate(h)).id))!.facts).to.not.have.property('mfaAt');
  });

  it('elevate stores the mfaAt it is given and makes none up', async () => {
    const { issuer } = await bootIssuer();
    const pending = () => issuer.issue(alice, facts(), { pending: { steps: ['totp'] } });
    const at = new Date('2026-10-21T08:00:20Z');

    const timed = await issuer.elevate(await pending(), { mfa: ['totp'], mfaAt: at });
    const untimed = await issuer.elevate(await pending(), { mfa: ['totp'] });

    expect((await issuer.restore(timed.id))!.facts.mfaAt?.getTime()).to.equal(at.getTime());
    expect((await issuer.restore(untimed.id))!.facts).to.not.have.property('mfaAt');
  });

  it('keeps the subject, the impersonator, the login facts, Creation and the expiry', async () => {
    const { issuer, store } = await bootIssuer();
    const admin = { type: 'user', id: 'admin' };
    const h = await issuer.issue(alice, facts({ impersonator: admin, authenticatedAt: LOGIN_AT }));
    const before = rowOf(store, h)!;
    const creation = before.Creation.toMillis();
    const expiration = before.Expiration!.toMillis();

    const r = await issuer.reissue(h, { assurance: 'aal2', mfa: ['totp'] });

    const row = rowOf(store, r)!;
    expect(row.Subject).to.deep.equal(alice);
    expect(row.Impersonator).to.deep.equal(admin);
    expect(row.Creation.toMillis()).to.equal(creation);
    expect(row.Expiration!.toMillis()).to.equal(expiration);
    const kept = (await issuer.restore(r.id))!.facts;
    expect(kept.impersonator).to.deep.equal(admin);
    expect([kept.method, kept.strategy, kept.authenticatedAt.getTime()]).to.deep.equal(['password', 'local', LOGIN_AT.getTime()]);
  });

  it('refuses an unknown session with InvalidOperation', async () => {
    const { issuer } = await bootIssuer();
    expect(await rejection(issuer.reissue({ id: 'kQ7c1d0yYcH1m3S2bA9x_w', state: 'active' }, { assurance: 'aal2' }))).to.be.instanceOf(InvalidOperation);
  });

  it('a ban that lands during the move is not undone', async () => {
    const { issuer, store } = await bootIssuer();
    const h = await issuer.issue(alice, facts());

    beforeNextWrite(store, () => issuer.revokeAll(alice));
    expect(await rejection(issuer.reissue(h, { assurance: 'aal2', mfa: ['totp'] }))).to.be.instanceOf(InvalidOperation);

    expect(await issuer.restore(h.id)).to.be.null;
    expect(rowsOf(store).size, 'no reissued row survives').to.equal(0);
  });

  it('a logout of the old id that lands during the move is not undone', async () => {
    const { issuer, store } = await bootIssuer();
    const h = await issuer.issue(alice, facts());

    beforeNextWrite(store, () => issuer.revoke(h));
    expect(await rejection(issuer.reissue(h, { assurance: 'aal2', mfa: ['totp'] }))).to.be.instanceOf(InvalidOperation);

    expect(rowsOf(store).size).to.equal(0);
  });

  it('of parallel reissues of one session exactly one succeeds', async () => {
    const { issuer, store } = await bootIssuer();
    const h = await issuer.issue(alice, facts());

    const results = await Promise.allSettled([issuer.reissue(h, { assurance: 'aal2', mfa: ['totp'] }), issuer.reissue(h, { assurance: 'aal2', mfa: ['totp'] })]);

    expect(results.filter((r) => r.status === 'fulfilled')).to.have.length(1);
    expect(rowsOf(store).size).to.equal(1);
  });
});
