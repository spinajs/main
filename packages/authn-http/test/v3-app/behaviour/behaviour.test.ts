import 'mocha';
import { expect } from 'chai';
import { FakeClock, SoftAuthenticator, planCases, runAuthnBehaviour } from '@spinajs/authn-testing';
import type { Facet, Harness, HttpResponse, SoftCreationOptions, SoftRequestOptions } from '@spinajs/authn-testing';
import { getOwnPath, isNonEmptyString, isPlainObject } from '@spinajs/util';

import { expectFailureBody, expectRefused } from '../answers.js';
import { Client, isRows, probe, read } from '../app.js';
import { stoppedClock } from '../clock.js';

import { ROUTES, httpHarness } from './harness.js';
import { RELYING_PARTY, passkeyHarness } from './webauthn-harness.js';

const RULES = ['A02', 'A05', 'A07', 'A08', 'A09', 'A15', 'A20', 'A22', 'A23', 'A26', 'A31'] as const;

// A02/local times argon2 against unknown logins; over the kit's fake strategy that measures nothing and can flake.
const FACETS = [...new Set(planCases([...RULES]).map((p) => p.kase.facet))].filter((f) => f !== 'A02/local');

/** Facets with a case whose need this harness lacks. packages.test.ts claims A09/http, authn-session claims A07/store. */
const PARTLY_PENDING: readonly Facet[] = ['A02/external', 'A07/store', 'A09/http'];

type Ceremony<O> = { challengeId: string; options: O };

const isCreation = (v: unknown): v is SoftCreationOptions => isNonEmptyString(getOwnPath(v, 'challenge')) && isNonEmptyString(getOwnPath(v, 'user.id')) && isPlainObject(getOwnPath(v, 'rp'));
const isRequest = (v: unknown): v is SoftRequestOptions => isNonEmptyString(getOwnPath(v, 'challenge'));
const ceremonyOf = <O>(res: HttpResponse, isOptions: (v: unknown) => v is O): Ceremony<O> => ({ challengeId: read(res.body, isNonEmptyString, 'challengeId'), options: read(res.body, isOptions, 'options') });

describe('behaviour rules over HTTP', function () {
  before(async function () {
    this.timeout(60000);
    // The first boot compiles the scanned controllers under ts-node, which can use up a case's 10 s limit.
    await (await httpHarness({ rule: 'A02', facet: 'A02/http', caseName: 'warm up', clock: new FakeClock(), config: {} })).dispose!();
  });

  runAuthnBehaviour([...RULES], httpHarness, { title: 'authn-http: rules on the kit fakes', claim: FACETS.filter((f) => !PARTLY_PENDING.includes(f)), facets: FACETS });

  runAuthnBehaviour(['A33'], passkeyHarness, { title: 'authn-http: A33 passkeys', claim: ['A33/http'] });

  describe('passkey routes: input the DTOs refuse', function () {
    this.timeout(60000);
    let h: Harness;
    const clock = stoppedClock();

    beforeEach(async () => {
      h = await passkeyHarness({ rule: 'A33', facet: 'A33/http', caseName: 'input', clock, config: {} });
    });

    afterEach(async () => {
      await h?.dispose?.();
    });

    const RESPONSE = { id: 'Y3JlZA', type: 'public-key', response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' } };

    it('a passkey login with a body the schema refuses answers the login failure body', async () => {
      for (const body of [{}, { challengeId: 'c' }, { challengeId: 'c', response: 'r' }, { challengeId: 'c', response: { ...RESPONSE, id: 'not base64url!' } }, { challengeId: 'c', response: RESPONSE, extra: 1 }]) {
        expectFailureBody(await new Client().send({ method: 'POST', path: '/auth/passkeys/login', body }));
      }
    });

    it('registration answers invalid_response, invalid_name or invalid_field; options and delete keep their answers', async () => {
      await h.seed!.user({ login: 'passkey-input@example.test', password: 'Passkey-Input-1' });
      const c = new Client();
      expect((await c.send(ROUTES.login!('passkey-input@example.test', 'Passkey-Input-1'))).status).to.eq(200);
      const register = (body: unknown) => c.send({ method: 'POST', path: '/user/passkeys', body });
      expectRefused(await register({ response: RESPONSE }), 400, 'invalid_response');
      expectRefused(await register({ challengeId: 'c', response: [] }), 400, 'invalid_response');
      expectRefused(await register({ challengeId: 'c', response: RESPONSE, name: 'bell' }), 400, 'invalid_name');
      expectRefused(await register({ challengeId: 'c', response: RESPONSE, label: 'x' }), 400, 'invalid_field');
      expectRefused(await c.send({ method: 'POST', path: '/user/passkeys/options', body: { label: 'x' } }), 400, 'invalid_field');
      expectRefused(await c.send({ method: 'DELETE', path: '/user/passkeys/not.an.id' }), 404, 'passkey_not_found');
    });
  });

  describe('step-up of an active session with a passkey', function () {
    this.timeout(60000);
    let h: Harness;
    const clock = stoppedClock();

    beforeEach(async () => {
      h = await passkeyHarness({ rule: 'A33', facet: 'A33/http', caseName: 'step-up', clock, config: {} }, { 'authn.mfa.steps': [{ name: 'webauthn', service: 'WebAuthnMfaStep' }] });
    });

    afterEach(async () => {
      await h?.dispose?.();
    });

    /** Logged in with the password alone (aal1), then a passkey registered. */
    async function signedIn(login: string): Promise<{ c: Client; key: SoftAuthenticator }> {
      const password = `Pass-${login}-1`;
      await h.seed!.user({ login, password });
      const c = new Client();
      expect((await c.send(ROUTES.login!(login, password))).status).to.eq(200);
      const key = new SoftAuthenticator({ seed: login });
      const { challengeId, options } = ceremonyOf(await c.post('/user/passkeys/options', {}), isCreation);
      const registered = await c.send({ method: 'POST', path: '/user/passkeys', body: { challengeId, response: key.create(options, RELYING_PARTY.origin) } });
      expect(registered.status, JSON.stringify(registered.body)).to.eq(200);
      return { c, key };
    }

    const challenge = async (c: Client, body?: object) => ceremonyOf(await c.post('/auth/passkeys/challenge', body), isRequest);
    const stepUpChallenge = (c: Client) => challenge(c, { purpose: 'mfa' });
    const authnOf = async (c: Client) => read(await probe(c), isPlainObject, 'principal.authn');
    const signed = (ceremony: Ceremony<SoftRequestOptions>, key: SoftAuthenticator, uv = true) => ({ challengeId: ceremony.challengeId, response: key.get(ceremony.options, RELYING_PARTY.origin, { uv }) });
    const passkeyLogin = async (c: Client, key: SoftAuthenticator, uv: boolean) => {
      const res = await c.send({ method: 'POST', path: '/auth/passkeys/login', body: signed(await challenge(c), key, uv) });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
    };
    const stepUp = (c: Client, answer: unknown) => c.send({ method: 'POST', path: '/auth/mfa/step-up', body: { step: 'webauthn', code: JSON.stringify(answer) } });

    it('the challenge allows the keys of the session identity, and its answer steps the session up', async () => {
      const { c, key } = await signedIn('passkey-step-up@example.test');
      const ceremony = await stepUpChallenge(c);
      expect(read(ceremony.options, isRows, 'allowCredentials').map((x) => x.id)).to.deep.eq([key.credentialId]);
      const res = await stepUp(c, signed(ceremony, key));
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      const authn = await authnOf(c);
      expect(authn).to.include({ assurance: 'aal2' });
      expect(authn).to.have.property('mfaAt');
    });

    it('refuses the challenge of another identity and an anonymous login challenge; a step-up challenge logs nobody in', async () => {
      const alice = await signedIn('passkey-alice@example.test');
      const bob = await signedIn('passkey-bob@example.test');
      expectFailureBody(await stepUp(alice.c, signed(await stepUpChallenge(bob.c), alice.key)));
      expectFailureBody(await stepUp(alice.c, signed(await challenge(new Client()), alice.key)));
      expectFailureBody(await new Client().send({ method: 'POST', path: '/auth/passkeys/login', body: signed(await stepUpChallenge(alice.c), alice.key) }));
      expect((await stepUp(alice.c, signed(await stepUpChallenge(alice.c), alice.key))).status).to.eq(200);
    });

    const options = (c: Client, reauthPassword?: string) => c.post('/user/passkeys/options', reauthPassword ? { reauthPassword } : {});
    const register = (c: Client, ceremony: Ceremony<SoftCreationOptions>, key: SoftAuthenticator) => c.send({ method: 'POST', path: '/user/passkeys', body: { challengeId: ceremony.challengeId, response: key.create(ceremony.options, RELYING_PARTY.origin) } });
    const remove = (c: Client, key: SoftAuthenticator) => c.send({ method: 'DELETE', path: `/user/passkeys/${key.credentialId}` });

    it('the first passkey needs the login alone; another one, and deleting one, a recent second factor the password does not replace', async () => {
      const login = 'passkey-second@example.test';
      const { c, key } = await signedIn(login);
      const other = new SoftAuthenticator({ seed: `${login}-2` });
      expectRefused(await options(c), 403, 'fresh_mfa_required');
      expectRefused(await options(c, `Pass-${login}-1`), 403, 'fresh_mfa_required');
      expectRefused(await remove(c, key), 403, 'fresh_mfa_required');

      expect((await stepUp(c, signed(await stepUpChallenge(c), key))).status).to.eq(200);
      const ceremony = ceremonyOf(await options(c), isCreation);
      expect((await register(c, ceremony, other)).status).to.eq(200);
      expect((await remove(c, key)).status).to.eq(200);
    });

    it('registering asks for the second factor itself, also with options handed out before the first passkey', async () => {
      const user = { login: 'passkey-register@example.test', password: 'Passkey-Register-1' };
      await h.seed!.user(user);
      const c = new Client();
      expect((await c.send(ROUTES.login!(user.login, user.password))).status).to.eq(200);
      const [first, second] = [ceremonyOf(await options(c), isCreation), ceremonyOf(await options(c), isCreation)];
      expect((await register(c, first, new SoftAuthenticator({ seed: 'register-1' }))).status).to.eq(200);
      expectRefused(await register(c, second, new SoftAuthenticator({ seed: 'register-2' })), 403, 'fresh_mfa_required');
    });

    it('a passkey login with user verification is a recent second factor for another passkey', async () => {
      const { c, key } = await signedIn('passkey-verified@example.test');
      await passkeyLogin(c, key, true);
      expect((await options(c)).status).to.eq(200);
      await passkeyLogin(c, key, false);
      expectRefused(await options(c), 403, 'fresh_mfa_required');
    });

    it('without a purpose an active session signs in again, which renews authenticatedAt', async () => {
      const { c, key } = await signedIn('passkey-again@example.test');
      const before = await authnOf(c);
      clock.tick(1000);
      await passkeyLogin(c, key, true);
      const after = await authnOf(c);
      expect(after).to.include({ method: 'webauthn', assurance: 'aal2' });
      expect(after).to.have.property('mfaAt');
      expect(Date.parse(read(after, isNonEmptyString, 'authenticatedAt'))).to.be.greaterThan(Date.parse(read(before, isNonEmptyString, 'authenticatedAt')));
    });

    for (const uv of [false, true]) {
      it(`a session of a passkey login ${uv ? 'with' : 'without'} user verification gets no step-up challenge, and the same key does not step it up`, async () => {
        const { c, key } = await signedIn(`passkey-twice-${uv}@example.test`);
        const prepared = await stepUpChallenge(c);
        await passkeyLogin(c, key, uv);
        const before = await authnOf(c);
        expect(before).to.include({ method: 'webauthn', assurance: uv ? 'aal2' : 'aal1' });
        expectRefused(await c.send({ method: 'POST', path: '/auth/passkeys/challenge', body: { purpose: 'mfa' } }), 403, 'same_factor');
        expectFailureBody(await stepUp(c, signed(prepared, key)));
        expect(await authnOf(c)).to.deep.eq(before);
      });
    }
  });

  runAuthnBehaviour(['A34'], httpHarness, { title: 'authn-http: A34 step-up', facets: ['A34/http'], claim: ['A34/http'] });

  runAuthnBehaviour(['A37'], httpHarness, { title: 'authn-http: A37 action hooks', facets: ['A37/core'], claim: ['A37/core'] });
});
