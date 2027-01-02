import 'mocha';
import { expect } from 'chai';
import { disposeTestApps } from '@spinajs/testing';
import type { IdentityRef, SessionHandle } from '@spinajs/authn/contracts';
import { fakeHash } from '@spinajs/authn-testing';
import { ActionHook } from '@spinajs/hooks';

import { flowCookieName } from '../src/flow/cookie.js';
import { FAKE_CLIENT_SECRET } from './support/fake-idp.js';
import { ENV, SESSION_COOKIE, world } from './support/world.js';
import type { World } from './support/world.js';
import { headerOf, locationOf } from './support/responses.js';

const FLOW = flowCookieName(ENV);

/** An app's hook that breaks, which is no refusal. */
class BrokenHook extends ActionHook<'authn.login.identified'> {
  public readonly actions = ['authn.login.identified'] as const;
  public before(): void {
    throw new Error('hook failed');
  }
}

async function sessionOf(w: World, id: IdentityRef): Promise<SessionHandle> {
  return w.sessions.issue(id, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
}

describe('authn-oidc login hardening', () => {
  afterEach(disposeTestApps);

  describe('per-provider linking switches against the core (D5)', () => {
    it('never provisions with the provider jit off, even when email matching finds nobody', async () => {
      const w = await world({ linking: { jit: true, byVerifiedEmail: false }, provider: { linking: { jit: false, byVerifiedEmail: true } } });
      w.identities.add({ login: 'alice@example.test', email: 'alice@example.test' });
      const { done } = await w.roundTrip({ claims: { sub: 'new', email: 'alice@example.test', email_verified: true } });
      expect(done.statusCode).to.eq(401);
      expect(w.identities.calls.provision).to.have.length(0);
    });

    it('links by email only to the identity whose stored email equals it, not to a login name', async () => {
      const w = await world({ linking: { jit: true, byVerifiedEmail: true }, provider: { linking: { byVerifiedEmail: true } } });
      w.identities.add({ login: 'alice@example.test', email: 'someone-else@example.test' });
      const { done } = await w.roundTrip({ claims: { sub: 'new', email: 'alice@example.test', email_verified: true } });
      expect(done.statusCode).to.eq(401);
      expect(w.identities.calls.provision).to.have.length(0);
    });

    it('links by a verified stored email when both switches are on, ignoring ASCII case', async () => {
      const w = await world({ linking: { jit: false, byVerifiedEmail: true }, provider: { linking: { byVerifiedEmail: true } } });
      const alice = w.identities.add({ login: 'alice', email: 'Alice@Example.test' });
      const { done } = await w.roundTrip({ claims: { sub: 'new', email: 'alice@example.test', email_verified: true } });
      expect(done.statusCode).to.eq(303);
      expect((await w.links.find('oidc:corp', 'new'))?.identity).to.deep.eq(alice);
    });

    for (const [off, global, own] of [
      ['global', false, true],
      ['provider', true, false],
    ] as const) {
      it(`refuses email matching with the ${off} switch off`, async () => {
        const w = await world({ linking: { jit: false, byVerifiedEmail: global }, provider: { linking: { byVerifiedEmail: own } } });
        const alice = w.identities.add({ login: 'alice', email: 'alice@example.test' });
        expect((await w.roundTrip({ claims: { sub: 'new', email: 'alice@example.test', email_verified: true } })).done.statusCode).to.eq(401);
        expect(await w.links.list(alice)).to.deep.eq([]);
      });
    }
  });

  it('takes the email and its verified flag from one document', async () => {
    const w = await world({ linking: { jit: false, byVerifiedEmail: true }, provider: { linking: { byVerifiedEmail: true } } });
    w.identities.add({ login: 'victim', email: 'victim@example.test' });
    // The ID token says some email is verified but names none; userinfo names the victim's.
    const { done } = await w.roundTrip({ claims: { sub: 'attacker' }, override: { email_verified: true }, userinfo: { email: 'victim@example.test' } });
    expect(done.statusCode).to.eq(401);
  });

  it('a throttled callback carries Retry-After', async () => {
    const w = await world({ throttle: { login: { ip: { free: 0, baseDelayMs: 5000, maxDelayMs: 5000 } } } });
    const alice = w.identities.add({ login: 'alice' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: 'kc-1' });
    await w.roundTrip({ claims: { sub: 'kc-1' } });
    const { done } = await w.roundTrip({ claims: { sub: 'kc-1' } });
    expect(done.statusCode).to.eq(401);
    expect(headerOf(done, 'Retry-After')).to.match(/^[1-9][0-9]*$/);
  });

  it('starts a link flow only same-origin or from the address bar', async () => {
    const w = await world();
    const alice = w.identities.add({ login: 'alice' });
    const session = await sessionOf(w, alice);
    for (const fetchSite of ['cross-site', 'same-site']) {
      expect((await w.login.beginLink('corp', { ...w.request(), session, fetchSite })).statusCode, fetchSite).to.eq(401);
    }
    for (const fetchSite of ['same-origin', 'none', undefined]) {
      expect((await w.login.beginLink('corp', { ...w.request(), session, ...(fetchSite ? { fetchSite } : {}) })).statusCode, String(fetchSite)).to.eq(302);
    }
  });

  it('hops same-site only for a callback whose state belongs to the flow cookie', async () => {
    const w = await world();
    const alice = w.identities.add({ login: 'alice' });
    const begun = await w.login.beginLink('corp', { ...w.request(), session: await sessionOf(w, alice) });
    const query = w.idp.authorize(locationOf(begun)!, { claims: { sub: 'kc-9' } });
    const forged = await w.login.callback('corp', { ...query, state: 'forged' }, { ...w.request({ [FLOW]: w.flowOf(begun) }, true), session: null });
    expect([forged.statusCode, locationOf(forged)]).to.deep.eq([303, '/login']);
  });

  it('unlinks one of several subjects of a provider only when the request names it', async () => {
    const w = await world();
    const alice = w.identities.add({ login: 'alice' });
    await w.passwords.set(alice, fakeHash('a-password'));
    await w.links.link(alice, { provider: 'oidc:corp', subject: 'a' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: 'b' });
    const session = await sessionOf(w, alice);
    expect((await w.login.unlink('corp', {}, { ...w.request(), session })).statusCode).to.eq(409);
    expect((await w.login.unlink('corp', { subject: 'b' }, { ...w.request(), session })).statusCode).to.eq(204);
    expect(await w.links.find('oidc:corp', 'b')).to.eq(null);
    expect(await w.links.find('oidc:corp', 'a')).to.not.eq(null);
  });

  it('a provider that cannot start a login is logged by error name only', async () => {
    const w = await world();
    w.idp.fail(w.idp.discoveryUrl, new TypeError(`discovery failed for ${FAKE_CLIENT_SECRET}`));
    expect((await w.login.begin('corp', {}, w.request())).statusCode).to.eq(401);
    expect(w.logged).to.have.length(1);
    expect(w.logged[0]).to.contain('starting a login').and.contain('oidc:corp').and.contain('"errorName":"TypeError"');
    expect(w.logged[0]).to.not.contain('discovery failed').and.not.contain(FAKE_CLIENT_SECRET);
  });

  describe('a flow started on another host than authn.http.publicOrigin', () => {
    const startOn = (w: World, ownOrigin: string | undefined) => w.login.begin('corp', {}, { ...w.request(), ownOrigin });

    it('warns once: the host-only flow cookie misses the callback', async () => {
      const w = await world();
      expect((await startOn(w, 'https://other.example.test')).statusCode).to.eq(302);
      await startOn(w, 'https://third.example.test');
      expect(w.logged).to.have.length(1);
      expect(w.logged[0]).to.contain('corp').and.contain('https://other.example.test').and.contain('https://app.example.test').and.contain('flow cookie').and.contain('redirectUri');
    });

    it('says nothing for the same host (scheme and port aside), a Host that is no origin or a provider redirectUri', async () => {
      const w = await world();
      for (const own of ['https://app.example.test', 'http://app.example.test:8080', undefined]) await startOn(w, own);
      expect(w.logged).to.deep.eq([]);
      const fixed = await world({ provider: { redirectUri: 'https://login.example.test/cb' } });
      await startOn(fixed, 'https://other.example.test');
      expect(fixed.logged).to.deep.eq([]);
    });
  });

  it('a login the hooks refuse is audited once, as a failure, and never as a success', async () => {
    const w = await world({ hooks: [new BrokenHook()] });
    const alice = w.identities.add({ login: 'alice' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: 'kc-1' });
    const { done } = await w.roundTrip({ claims: { sub: 'kc-1' } });
    expect(done.statusCode).to.eq(401);
    expect(done.cookies.some((c) => c.Name === SESSION_COOKIE)).to.eq(false);
    const logins = w.events.all().filter((e) => e.type === 'login' || e.type === 'session.issue');
    expect(logins).to.have.length(1);
    expect(logins[0]).to.deep.include({ type: 'login', outcome: 'failure', strategy: 'oidc:corp', reason: 'hook_error', identity: alice });
    expect(await w.sessions.storage.storedKeys()).to.deep.eq([]);
  });
});
