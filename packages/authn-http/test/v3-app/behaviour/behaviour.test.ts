import 'mocha';
import { expect } from 'chai';
import { FakeClock, SoftAuthenticator, planCases, runAuthnBehaviour } from '@spinajs/authn-testing';
import type { Harness, HttpResponse, ProbeBody, SoftCreationOptions, SoftRequestOptions } from '@spinajs/authn-testing';

import { config } from '../app.js';
import { LaneClient, expectFailureBody, expectRefused, later } from '../suites/mfa-enrolment.js';

import { PORTS, ROUTES, bootBehaviourApp, httpHarness, laneHttpHarness, shutdownBehaviourApp, supports } from './harness.js';
import { LANE_RP, webauthnLane } from './webauthn-harness.js';

/**
 * The README's N8a facets but A09/http: two of its cases need N8b's routes (tokenList, mfaEnrol) and the kit claims
 * whole facets, so they stay pending; every other A09/http case runs and must pass (pinned below).
 */
const CLAIM = ['A02/core', 'A02/http', 'A05/core', 'A05/http', 'A07/http', 'A08/http', 'A15/core', 'A20/http', 'A22/http', 'A23/http'] as const;

const RULES = ['A02', 'A05', 'A07', 'A08', 'A09', 'A15', 'A20', 'A22', 'A23'] as const;

// A02/local (N3) times argon2 against unknown logins; over the kit's fake strategy that measures nothing and can flake.
const FACETS = [...new Set(planCases([...RULES]).map((p) => p.kase.facet))].filter((f) => f !== 'A02/local');

/** `<facet> <need>` of every case left pending here; the need comes from N10, N2 and N8b. */
const EXPECTED_PENDING = ['A02/external external', 'A07/store sessionStorage', 'A09/http http.routes.mfaEnrol', 'A09/http http.routes.tokenList'];

const SR_CASES = [
  'A05 SR-03 spoofed X-Forwarded-For is ignored',
  'A09 SR-07 pending whoami shows only MfaRequired',
  'A09 SR-07 pending session cannot impersonate',
  'A20 SR-06 impersonation expires after maxMinutes',
  'A20 SR-06 banning the impersonator ends the impersonation',
  'A22 SR-12 cross-origin cookie POST refused',
];

const have = (need: string): boolean => (need.startsWith('http.routes.') ? need.slice('http.routes.'.length) in ROUTES : need === 'fakeDate' || (PORTS as readonly string[]).includes(need));

describe('N8a behaviour rules over HTTP (test/v3-app)', function () {
  before(async function () {
    this.timeout(60000);
    await bootBehaviourApp();
    // The first server start compiles the scanned controllers under ts-node, which can use up a case's 10 s limit.
    await (await httpHarness({ rule: 'A02', facet: 'A02/http', caseName: 'warm up', clock: new FakeClock(), config: {} })).dispose!();
  });

  after(async function () {
    this.timeout(60000);
    await shutdownBehaviourApp();
  });

  it('the only pending cases are those needing external, sessionStorage or the N8b routes tokenList and mfaEnrol; every SR case runs', () => {
    const planned = planCases([...RULES], { facets: FACETS });
    const missing = planned.flatMap((p) => p.kase.needs.filter((n) => !have(n)).map((n) => `${p.kase.facet} ${n}`));
    expect([...new Set(missing)].sort()).to.deep.eq(EXPECTED_PENDING);
    if (!missing.some((m) => m.startsWith('A09/http '))) expect(CLAIM, 'A09/http has every need now: claim it').to.include('A09/http');
    // A config computed from the prepared state cannot be checked before the case runs.
    const unsupported = planned.filter((p) => typeof p.kase.config === 'object' && !supports(p.kase.config)).map((p) => p.kase.name);
    expect(unsupported, 'cases the harness config cannot apply go pending').to.deep.eq([]);
    const sr = planned.filter((p) => / SR-\d+ /.test(p.kase.name));
    expect(sr.map((p) => p.kase.name)).to.include.members(SR_CASES);
    expect(sr.filter((p) => p.kase.needs.some((n) => !have(n))).map((p) => p.kase.name)).to.deep.eq([]);
  });

  runAuthnBehaviour([...RULES], httpHarness, { title: 'authn-http: plan list (N8a task 8)', claim: [...CLAIM], facets: FACETS });

  describe('passkey routes: input the DTOs refuse (V2)', () => {
    let h: Harness;

    beforeEach(async () => {
      h = await laneHttpHarness(webauthnLane)({ rule: 'A34', facet: 'A34/http', caseName: 'input', clock: new FakeClock(), config: {} });
    });

    afterEach(async () => {
      await h?.dispose?.();
    });

    const errorOf = (res: HttpResponse) => [res.status, (res.body as { error?: unknown } | undefined)?.error];
    const RESPONSE = { id: 'Y3JlZA', type: 'public-key', response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' } };

    it('a passkey login with a body the schema refuses answers the login failure body', async () => {
      for (const body of [{}, { challengeId: 'c' }, { challengeId: 'c', response: 'r' }, { challengeId: 'c', response: { ...RESPONSE, id: 'not base64url!' } }, { challengeId: 'c', response: RESPONSE, extra: 1 }]) {
        expectFailureBody(await new LaneClient(h).send({ method: 'POST', path: '/auth/passkeys/login', body }));
      }
    });

    it('registration answers invalid_response, invalid_name or invalid_field; options and delete keep their answers', async () => {
      await h.seed!.user({ login: 'passkey-input@example.test', password: 'Passkey-Input-1' });
      const c = new LaneClient(h);
      expect((await c.send(ROUTES.login!('passkey-input@example.test', 'Passkey-Input-1'))).status).to.eq(200);
      const register = (body: unknown) => c.send({ method: 'POST', path: '/user/passkeys', body });
      expect(errorOf(await register({ response: RESPONSE }))).to.deep.eq([400, 'invalid_response']);
      expect(errorOf(await register({ challengeId: 'c', response: [] }))).to.deep.eq([400, 'invalid_response']);
      expect(errorOf(await register({ challengeId: 'c', response: RESPONSE, name: 'bell' }))).to.deep.eq([400, 'invalid_name']);
      expect(errorOf(await register({ challengeId: 'c', response: RESPONSE, label: 'x' }))).to.deep.eq([400, 'invalid_field']);
      expect(errorOf(await c.send({ method: 'POST', path: '/user/passkeys/options', body: { label: 'x' } }))).to.deep.eq([400, 'invalid_field']);
      expect(errorOf(await c.send({ method: 'DELETE', path: '/user/passkeys/not.an.id' }))).to.deep.eq([404, 'passkey_not_found']);
    });
  });

  describe('passkey registration, login and removal', () => {
    const PASSWORD = 'Passkey-Life-Pass-1';
    let h: Harness;
    let c: LaneClient;
    let key: SoftAuthenticator;

    beforeEach(async () => {
      h = await laneHttpHarness(webauthnLane)({ rule: 'A34', facet: 'A34/http', caseName: 'passkeys', clock: new FakeClock(), config: {} });
      const login = 'passkey-life@example.test';
      await h.seed!.user({ login, password: PASSWORD });
      c = new LaneClient(h);
      expect((await c.send(ROUTES.login!(login, PASSWORD))).status).to.eq(200);
      key = new SoftAuthenticator({ seed: login });
    });

    afterEach(async () => {
      await h?.dispose?.();
    });

    const options = (body: object = {}) => c.send({ method: 'POST', path: '/user/passkeys/options', body });
    const register = (asked: HttpResponse, body: object = {}) => {
      const { challengeId, options: creation } = asked.body as { challengeId: string; options: SoftCreationOptions };
      return c.send({ method: 'POST', path: '/user/passkeys', body: { challengeId, response: key.create(creation, LANE_RP.origin), ...body } });
    };
    const listed = async () => ((await c.send({ method: 'GET', path: '/user/passkeys' })).body as { id: string }[]).map((p) => p.id);
    const signIn = async (client: LaneClient) => {
      const { challengeId, options: request } = (await client.send({ method: 'POST', path: '/auth/passkeys/challenge' })).body as { challengeId: string; options: SoftRequestOptions };
      const body = { challengeId, response: key.get(request, LANE_RP.origin, { uv: true }) };
      return { body, res: await client.send({ method: 'POST', path: '/auth/passkeys/login', body }) };
    };

    it('registering on a stale login needs the password, for the options and for the key', async () => {
      await later(301, async () => {
        expectRefused(await options(), 403, 'fresh_auth_required');
        const reauthPassword = PASSWORD;
        expectRefused(await register(await options({ reauthPassword })), 403, 'fresh_auth_required');
        expect(await listed()).to.deep.eq([]);
        expect((await register(await options({ reauthPassword }), { reauthPassword })).status).to.eq(200);
        expect(await listed()).to.deep.eq([key.credentialId]);
      });
    });

    it('a registered passkey logs in once per assertion, and no longer after it is deleted', async () => {
      expect((await register(await options())).status).to.eq(200);
      const other = new LaneClient(h);
      const first = await signIn(other);
      expect(first.res.status, JSON.stringify(first.res.body)).to.eq(200);
      expect(other.cookie, 'the login sets the session cookie').to.be.a('string');
      expectFailureBody(await new LaneClient(h).send({ method: 'POST', path: '/auth/passkeys/login', body: first.body }));

      expect((await c.send({ method: 'DELETE', path: `/user/passkeys/${key.credentialId}` })).status).to.eq(200);
      expect(await listed()).to.deep.eq([]);
      const stranger = new LaneClient(h);
      expectFailureBody((await signIn(stranger)).res);
      expect(stranger.cookie).to.eq(undefined);
    });
  });

  describe('step-up of an active session with a passkey', () => {
    type Ceremony<O> = { challengeId: string; options: O };
    let h: Harness;
    let steps: unknown;

    beforeEach(async () => {
      steps = config().get('authn.mfa.steps');
      config().set('authn.mfa.steps', [{ name: 'webauthn', service: 'WebAuthnMfaStep' }]);
      h = await laneHttpHarness(webauthnLane)({ rule: 'A34', facet: 'A34/http', caseName: 'step-up', clock: new FakeClock(), config: {} });
    });

    afterEach(async () => {
      await h?.dispose?.();
      config().set('authn.mfa.steps', steps);
    });

    /** Logged in with the password alone (aal1), then a passkey registered. */
    async function signedIn(login: string): Promise<{ c: LaneClient; key: SoftAuthenticator }> {
      const password = `Pass-${login}-1`;
      await h.seed!.user({ login, password });
      const c = new LaneClient(h);
      expect((await c.send(ROUTES.login!(login, password))).status).to.eq(200);
      const key = new SoftAuthenticator({ seed: login });
      const { challengeId, options } = (await c.send({ method: 'POST', path: '/user/passkeys/options', body: {} })).body as Ceremony<SoftCreationOptions>;
      const registered = await c.send({ method: 'POST', path: '/user/passkeys', body: { challengeId, response: key.create(options, LANE_RP.origin) } });
      expect(registered.status, JSON.stringify(registered.body)).to.eq(200);
      return { c, key };
    }

    const challenge = async (c: LaneClient, body?: object) => (await c.send({ method: 'POST', path: '/auth/passkeys/challenge', ...(body ? { body } : {}) })).body as Ceremony<SoftRequestOptions>;
    const stepUpChallenge = (c: LaneClient) => challenge(c, { purpose: 'mfa' });
    const authnOf = async (c: LaneClient) => ((await c.send({ method: 'GET', path: h.http!.probePath })).body as ProbeBody).principal?.authn;
    const signed = (ceremony: Ceremony<SoftRequestOptions>, key: SoftAuthenticator, uv = true) => ({ challengeId: ceremony.challengeId, response: key.get(ceremony.options, LANE_RP.origin, { uv }) });
    const passkeyLogin = async (c: LaneClient, key: SoftAuthenticator, uv: boolean) => {
      const res = await c.send({ method: 'POST', path: '/auth/passkeys/login', body: signed(await challenge(c), key, uv) });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
    };
    const stepUp = (c: LaneClient, answer: unknown) => c.send({ method: 'POST', path: '/auth/mfa/step-up', body: { step: 'webauthn', code: JSON.stringify(answer) } });

    it('the challenge allows the keys of the session identity, and its answer steps the session up', async () => {
      const { c, key } = await signedIn('passkey-step-up@example.test');
      const ceremony = await stepUpChallenge(c);
      expect((ceremony.options as { allowCredentials?: { id: string }[] }).allowCredentials?.map((x) => x.id)).to.deep.eq([key.credentialId]);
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
      expectFailureBody(await stepUp(alice.c, signed(await challenge(new LaneClient(h)), alice.key)));
      expectFailureBody(await new LaneClient(h).send({ method: 'POST', path: '/auth/passkeys/login', body: signed(await stepUpChallenge(alice.c), alice.key) }));
      expect((await stepUp(alice.c, signed(await stepUpChallenge(alice.c), alice.key))).status).to.eq(200);
    });

    const options = (c: LaneClient, reauthPassword?: string) => c.send({ method: 'POST', path: '/user/passkeys/options', body: reauthPassword ? { reauthPassword } : {} });
    const register = (c: LaneClient, ceremony: Ceremony<SoftCreationOptions>, key: SoftAuthenticator) => c.send({ method: 'POST', path: '/user/passkeys', body: { challengeId: ceremony.challengeId, response: key.create(ceremony.options, LANE_RP.origin) } });
    const remove = (c: LaneClient, key: SoftAuthenticator) => c.send({ method: 'DELETE', path: `/user/passkeys/${key.credentialId}` });

    it('the first passkey needs the login alone; another one, and deleting one, a recent second factor the password does not replace', async () => {
      const login = 'passkey-second@example.test';
      const { c, key } = await signedIn(login);
      const other = new SoftAuthenticator({ seed: `${login}-2` });
      expectRefused(await options(c), 403, 'fresh_mfa_required');
      expectRefused(await options(c, `Pass-${login}-1`), 403, 'fresh_mfa_required');
      expectRefused(await remove(c, key), 403, 'fresh_mfa_required');

      expect((await stepUp(c, signed(await stepUpChallenge(c), key))).status).to.eq(200);
      const ceremony = (await options(c)).body as Ceremony<SoftCreationOptions>;
      expect((await register(c, ceremony, other)).status).to.eq(200);
      expect((await remove(c, key)).status).to.eq(200);
    });

    it('registering asks for the second factor itself, also with options handed out before the first passkey', async () => {
      const user = { login: 'passkey-register@example.test', password: 'Passkey-Register-1' };
      await h.seed!.user(user);
      const c = new LaneClient(h);
      expect((await c.send(ROUTES.login!(user.login, user.password))).status).to.eq(200);
      const [first, second] = [(await options(c)).body, (await options(c)).body] as Ceremony<SoftCreationOptions>[];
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
      await passkeyLogin(c, key, true);
      const after = await authnOf(c);
      expect(after).to.include({ method: 'webauthn', assurance: 'aal2' });
      expect(after).to.have.property('mfaAt');
      expect(new Date(after!.authenticatedAt).getTime()).to.be.greaterThan(new Date(before!.authenticatedAt).getTime());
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
});
