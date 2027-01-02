import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import * as cs from 'cookie-signature';
import { DI, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';
import { ServerMiddleware } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { AuthenticationStrategy, AuthnThrottle, CredentialExtractor, IMPERSONATION_BLOCK, IdentityStore, ImpersonationGuard, PrincipalFactory, Session, SessionIssuer } from '@spinajs/authn';
import type { AuthnContext, AuthnFacts, Credentials, IdentityRef, Principal, SignedRequest, StrategyOutcome } from '@spinajs/authn';
import { MemorySessionStore } from '@spinajs/authn-session';
import { FakeIdentityStore, FakeImpersonationGuard, FakeStrategy, RecordingPrincipalFactory, RecordingThrottle, generateKeyPair, signCompactJws } from '@spinajs/authn-testing';
import type { ProbeBody } from '@spinajs/authn-testing';

import { AuthnPrincipalResolver } from '../../src/api.js';
import { AuthnMiddleware } from '../../src/middleware/authn.js';
import { KeyPrincipalResolver, TokenPrincipalResolver } from '../../src/resolvers/credential.js';
import { SessionPrincipalResolver } from '../../src/resolvers/session.js';
import { ApiKeyHeaderExtractor, AuthorizationBearerExtractor, HttpSignatureExtractor } from '../../src/extractors/index.js';
import { registerAuthnHttpV3 } from '../../src/v3/register.js';
import { AUTHN_PROBE_PATH, authnProbeHits } from './probe.js';
import { COOKIE_SECRET, bind, startHttpApp } from './app.js';
import type { HttpApp, HttpCall } from './app.js';
import { AuthnProbeController } from '../support/AuthnProbeController.js';
import { disposeTestApps, setPastSchema } from '@spinajs/testing';
import { MemoryTarget } from '@spinajs/log';
import { sha256 } from '@spinajs/util/crypto';

chai.use(chaiAsPromised);

const PUBLIC_ORIGIN = 'https://api.example.test';

const SIGNING_KEY = generateKeyPair('EdDSA');
const jwsOf = (typ: string, kid = 'k1') => signCompactJws({ alg: 'EdDSA', kid, typ }, { iss: 'x', aud: 'y', iat: 1, exp: 2 }, SIGNING_KEY);

const INVALID: StrategyOutcome = { ok: false, reason: 'invalid_credentials' };
const UNSUPPORTED: StrategyOutcome = { ok: false, reason: 'unsupported_credentials' };

/** The class the app registers as Session. */
@NewInstance()
class AppSession extends Session {}

/** A resolver of the app; leaves every request to the next one unless a case gives it an answer. */
abstract class ScriptedResolver extends AuthnPrincipalResolver {
  public answer: Principal | null | undefined;
  public readonly asked: { req: Request; credentials: Credentials | null }[] = [];

  public async resolve(req: Request, credentials: Credentials | null): Promise<Principal | null | undefined> {
    this.asked.push({ req, credentials });
    return this.answer;
  }

  public reset(): void {
    this.answer = undefined;
    this.asked.length = 0;
  }
}

/** Asked before the built-in resolvers (45, 50, 100) and registered after them. */
class FirstResolver extends ScriptedResolver {
  public readonly order = 10;
}

class LastResolver extends ScriptedResolver {
  public readonly order = 200;
}

/** Asked before the built-in extractors (10, 20, 30) and registered after them; finds nothing unless a case gives it an answer. */
class FirstExtractor extends CredentialExtractor {
  public readonly order = 5;
  public answer: Credentials | null = null;

  public extract(): Credentials | null {
    return this.answer;
  }
}

/** The fakes of the suite; one set for its one app. */
function suiteFakes() {
  const tokens = new Map<string, StrategyOutcome>();
  const jws = new Map<string, StrategyOutcome>();
  const signatures = new Map<string, StrategyOutcome>();
  const ctxs: AuthnContext[] = [];
  const keyOf = (v: string) => [{ kind: 'account', value: sha256(v).slice(0, 16) }];

  const tokenStrategy = new FakeStrategy({
    name: 'token',
    kinds: ['bearer'],
    interactive: false,
    keys: (c) => keyOf(String((c as { token?: unknown }).token)),
    verify: (c, ctx) => {
      ctxs.push(ctx);
      return c.kind === 'bearer' ? (tokens.get(String(c.token)) ?? INVALID) : UNSUPPORTED;
    },
  });
  const keyStrategy = new FakeStrategy({
    name: 'keys',
    kinds: ['jws-assertion', 'http-signature'],
    interactive: false,
    keys: (c) => keyOf(c.kind),
    verify: (c, ctx) => {
      ctxs.push(ctx);
      if (c.kind === 'jws-assertion') return jws.get(String(c.jws)) ?? INVALID;
      if (c.kind === 'http-signature') return signatures.get((c.request as SignedRequest).headers.signature) ?? INVALID;
      return UNSUPPORTED;
    },
  });

  return { identities: new FakeIdentityStore(), principals: new RecordingPrincipalFactory(), throttle: new RecordingThrottle(), tokens, jws, signatures, tokenStrategy, keyStrategy, ctxs };
}

const startMiddlewareApp = (s: ReturnType<typeof suiteFakes>): Promise<HttpApp> =>
  startHttpApp({
    controllers: [AuthnProbeController],
    authn: {
      strategies: [
        { name: 'token', service: 'SuiteTokenStrategy' },
        { name: 'keys', service: 'SuiteKeyStrategy' },
      ],
      throttle: { service: 'SuiteThrottle' },
      http: { publicOrigin: PUBLIC_ORIGIN },
    },
    register: (c: IContainer) => {
      bind(c, IdentityStore, 'SuiteIdentityStore', s.identities);
      bind(c, PrincipalFactory, 'SuitePrincipalFactory', s.principals);
      bind(c, ImpersonationGuard, 'SuiteImpersonationGuard', new FakeImpersonationGuard());
      bind(c, AuthnThrottle, 'SuiteThrottle', s.throttle);
      bind(c, AuthenticationStrategy, 'SuiteTokenStrategy', s.tokenStrategy);
      bind(c, AuthenticationStrategy, 'SuiteKeyStrategy', s.keyStrategy);
      c.register(LastResolver).as(AuthnPrincipalResolver);
      c.register(FirstResolver).as(AuthnPrincipalResolver);
      c.register(FirstExtractor).as(CredentialExtractor);
      c.register(AppSession).as(Session);
    },
  });

const FACTS = (over: Partial<AuthnFacts> = {}): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal2', mfa: ['totp'], authenticatedAt: new Date(), ...over });

describe('AuthnMiddleware, extractors and principal resolvers', function () {
  this.timeout(60000);

  const s = suiteFakes();
  let app: HttpApp;
  let issuer: SessionIssuer;
  let resolvers: AuthnPrincipalResolver[];
  let first: ScriptedResolver;
  let last: ScriptedResolver;
  let extractor: FirstExtractor;
  let alice: IdentityRef;
  let bob: IdentityRef;

  const cookieOf = (rawId: string) => app.cookie(rawId);
  const bareCookieOf = (rawId: string, secret = COOKIE_SECRET) => `ssid=${encodeURIComponent(cs.sign(rawId, secret))}`;

  async function probe(headers: HttpCall['headers'] = {}, { query = '', ...call }: Omit<HttpCall, 'headers'> & { query?: string } = {}) {
    const before = authnProbeHits();
    const res = await app.send(`/${AUTHN_PROBE_PATH}${query}`, { ...call, headers });
    return { ...res, body: res.body as ProbeBody & { session: { state: string } | null }, ran: authnProbeHits() > before };
  }

  const tokenFor = (id: IdentityRef, extra: Partial<Extract<StrategyOutcome, { ok: true }>> = {}): string => {
    const token = `spt_${randomBytes(12).toString('base64url')}`;
    s.tokens.set(token, { ok: true, identity: id, method: 'token', ...extra });
    return token;
  };
  const sigHeaders = (signature: string, extra: Record<string, string> = {}) => ({ Signature: signature, 'Signature-Input': 'sig=("@method" "@target-uri");keyid="k1";created=1;expires=2;nonce="n"', 'X-Extra': 'Mixed-Case', ...extra });

  async function principalWith(headers: Record<string, string | string[]> = {}) {
    const res = await probe(headers);
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    return res.body.principal;
  }

  before(async () => {
    app = await startMiddlewareApp(s);
    issuer = await app.container.resolve(SessionIssuer);
    resolvers = await app.container.resolve(Array.ofType(AuthnPrincipalResolver));
    first = resolvers.find((r) => r instanceof FirstResolver)!;
    last = resolvers.find((r) => r instanceof LastResolver)!;
    extractor = (await app.container.resolve(Array.ofType(CredentialExtractor))).find((e) => e instanceof FirstExtractor)!;
  });

  beforeEach(() => {
    alice = s.identities.add({ login: `alice-${randomUUID()}` });
    bob = s.identities.add({ login: `bob-${randomUUID()}` });
    s.ctxs.length = 0;
    s.tokenStrategy.verifyCalls.length = 0;
    s.keyStrategy.verifyCalls.length = 0;
    first.reset();
    last.reset();
    extractor.answer = null;
  });

  after(() => app?.dispose());

  describe('registration', () => {
    it('orders: middleware 5, resolvers 45/50/100, extractors signature < Authorization < api key', () => {
      expect(new AuthnMiddleware().Order).to.eq(5);
      expect([new KeyPrincipalResolver().order, new TokenPrincipalResolver().order, new SessionPrincipalResolver().order]).to.deep.eq([45, 50, 100]);
      const sig = new HttpSignatureExtractor().order;
      const auth = new AuthorizationBearerExtractor().order;
      const key = new ApiKeyHeaderExtractor().order;
      expect(sig).to.be.lessThan(auth);
      expect(auth).to.be.lessThan(key);
    });

    it('loading the package registered the 3.0 layer in the root once; registerAuthnHttpV3 registers it in the container it is given', async () => {
      expect(DI.getRegisteredTypes(AuthnPrincipalResolver)).to.have.members([KeyPrincipalResolver, TokenPrincipalResolver, SessionPrincipalResolver, LastResolver, FirstResolver]);
      expect(DI.getRegisteredTypes(CredentialExtractor)).to.have.members([HttpSignatureExtractor, AuthorizationBearerExtractor, ApiKeyHeaderExtractor, FirstExtractor]);
      expect(DI.getRegisteredTypes(ServerMiddleware).filter((t) => t === AuthnMiddleware)).to.have.length(1);
      const child = DI.child();
      await registerAuthnHttpV3(child);
      expect(child.getRegisteredTypes(AuthnPrincipalResolver, false)).to.have.members([KeyPrincipalResolver, TokenPrincipalResolver, SessionPrincipalResolver]);
      expect(child.getRegisteredTypes(CredentialExtractor, false)).to.have.members([HttpSignatureExtractor, AuthorizationBearerExtractor, ApiKeyHeaderExtractor]);
      expect(child.getRegisteredTypes(ServerMiddleware, false)).to.include(AuthnMiddleware);
      await child.dispose();
    });
  });

  describe('session cookie', () => {
    it('a plain object from the issuer becomes the class registered as Session', async () => {
      const h = await issuer.issue(alice, FACTS());
      const { handle, identity, facts } = (await issuer.restore(h.id))!;
      const seen = sinon.spy(resolvers.find((r) => r instanceof SessionPrincipalResolver)!, 'resolve');
      const restore = sinon.stub(issuer, 'restore').resolves({ handle, identity, facts, data: [] } as unknown as Session);
      try {
        expect((await principalWith({ Cookie: cookieOf(h.id) }))?.id).to.eq(alice.id);
        expect(seen.lastCall.args[0].storage.AuthnSession).to.be.instanceOf(AppSession);
      } finally {
        restore.restore();
        seen.restore();
      }
    });

    it('the issuer restores the session once per request, also an impersonation', async () => {
      const own = await issuer.issue(alice, FACTS());
      const impersonation = await issuer.issue(bob, FACTS({ impersonator: alice }));
      await issuer.set(impersonation, IMPERSONATION_BLOCK, { startedAt: new Date().toISOString() });
      const restore = sinon.spy(issuer, 'restore');
      try {
        expect((await principalWith({ Cookie: cookieOf(own.id) }))?.id).to.eq(alice.id);
        expect(restore.callCount).to.eq(1);
        const p = await principalWith({ Cookie: cookieOf(impersonation.id) });
        expect(p).to.include({ type: 'user', id: bob.id });
        expect(p?.authn?.impersonator, 'still checked').to.deep.eq({ type: 'user', id: alice.id });
        expect(restore.callCount).to.eq(2);
      } finally {
        restore.restore();
      }
    });

    it('an active session restores into a principal with authn facts and no-store', async () => {
      const h = await issuer.issue(alice, FACTS());
      const res = await probe({ Cookie: cookieOf(h.id) });
      expect(res.status).to.eq(200);
      expect(res.body.session).to.deep.eq({ state: 'active' });
      const p = res.body.principal;
      expect(p).to.include({ type: 'user', id: alice.id, source: 'session' });
      expect(p?.authn).to.include({ method: 'password', strategy: 'local', assurance: 'aal2' });
      expect(p?.authn?.sessionHandle).to.be.a('string').and.not.eq(h.id);
      expect(p?.ceiling).to.eq(undefined);
      expect(res.headers['cache-control']).to.eq('no-store');
    });

    it('sends no cookie for an authenticated request: the idle expiry slides in the issuer, the cookie stays a browser-session cookie', async () => {
      const h = await issuer.issue(alice, FACTS());
      const res = await probe({ Cookie: cookieOf(h.id) });
      expect(res.status).to.eq(200);
      expect(res.headers['set-cookie']).to.eq(undefined);
    });

    it('a signed cookie without the s: prefix restores too', async () => {
      const h = await issuer.issue(alice, FACTS());
      expect((await principalWith({ Cookie: bareCookieOf(h.id) }))?.id).to.eq(alice.id);
    });

    it('a bad signature restores no session', async () => {
      const h = await issuer.issue(alice, FACTS());
      const res = await probe({ Cookie: bareCookieOf(h.id, 'another-secret') });
      expect(res.body).to.deep.include({ session: null, principal: null });
      const signed = await probe({ Cookie: `ssid=${encodeURIComponent('s:' + cs.sign(h.id, 'another-secret'))}` });
      expect(signed.body).to.deep.include({ session: null, principal: null });
    });

    it('an unknown session id restores no session', async () => {
      const res = await probe({ Cookie: cookieOf(randomBytes(16).toString('base64url')) });
      expect(res.body.session).to.eq(null);
      expect(res.body.principal).to.eq(null);
      expect(res.headers['cache-control']).to.not.eq('no-store');
    });

    it('a bad signature and an unknown session id each log one hashed value, never the raw one or its storage key', async () => {
      const warnings = () => app.container.get(MemoryTarget)!.getRecords().map((r) => r.Variables);
      const rawId = randomBytes(16).toString('base64url');
      for (const cookie of [bareCookieOf(rawId, 'another-secret'), cookieOf(rawId)]) {
        const before = warnings().length;
        await probe({ Cookie: cookie });
        const logged = warnings().slice(before);
        expect(logged, cookie).to.have.length(1);
        const signature = decodeURIComponent(cookie).split('.').at(-1)!;
        for (const secret of [rawId, sha256(rawId), signature]) expect(JSON.stringify(logged), cookie).to.not.contain(secret);
      }
    });

    it('a signed session id over 128 characters never reaches the session store; one of 128 does', async () => {
      const restore = sinon.spy(MemorySessionStore.prototype, 'restore');
      try {
        const over = await probe({ Cookie: cookieOf('x'.repeat(129)) });
        expect(over.body).to.deep.include({ session: null, principal: null });
        expect(restore.callCount).to.eq(0);

        const at = await probe({ Cookie: cookieOf('x'.repeat(128)) });
        expect(at.body).to.deep.include({ session: null, principal: null });
        expect(restore.callCount).to.eq(1);
      } finally {
        restore.restore();
      }
    });

    it('a pending session sets AuthnSession and yields no principal', async () => {
      const h = await issuer.issue(alice, FACTS({ assurance: 'aal1', mfa: [] }), { pending: { steps: ['totp'] } });
      const res = await probe({ Cookie: cookieOf(h.id) });
      expect(res.body.session).to.deep.eq({ state: 'pending' });
      expect(res.body.principal).to.eq(null);
      expect(res.headers['cache-control']).to.eq('no-store');
    });

    it('ActiveRole in the session becomes ceiling.roles, built by PrincipalFactory', async () => {
      const h = await issuer.issue(alice, FACTS());
      await issuer.set(h, 'ActiveRole', 'editor');
      const p = await principalWith({ Cookie: cookieOf(h.id) });
      expect(p?.ceiling).to.deep.eq({ roles: ['editor'] });
      expect(s.principals.calls.at(-1)?.extra.ceiling).to.deep.eq({ roles: ['editor'] });
    });

    it('a malformed ActiveRole narrows to no role rather than none at all', async () => {
      const h = await issuer.issue(alice, FACTS());
      await issuer.set(h, 'ActiveRole', ['admin']);
      const p = await principalWith({ Cookie: cookieOf(h.id) });
      expect(p?.ceiling).to.deep.eq({ roles: [] });
    });

    it('a banned subject gets no principal and every session of it ends', async () => {
      const h1 = await issuer.issue(alice, FACTS());
      const h2 = await issuer.issue(alice, FACTS());
      const imp = await issuer.issue(bob, FACTS({ impersonator: alice }));
      s.identities.setStatus(alice, { banned: true });
      const res = await probe({ Cookie: cookieOf(h1.id) });
      expect(res.body.principal).to.eq(null);
      expect(res.body.session, 'the ended session is not left in AuthnSession').to.eq(null);
      expect(res.headers['cache-control']).to.eq('no-store');
      expect(await issuer.restore(h1.id)).to.eq(null);
      expect(await issuer.restore(h2.id), 'another session of the banned subject').to.eq(null);
      expect(await issuer.restore(imp.id), 'an impersonation by the banned subject').to.eq(null);
    });

    for (const [label, status] of [
      ['inactive', { active: false }],
      ['deleted', { deleted: true }],
    ] as const) {
      it(`a subject found ${label} gets no principal and its other sessions end`, async () => {
        const h1 = await issuer.issue(alice, FACTS());
        const h2 = await issuer.issue(alice, FACTS());
        s.identities.setStatus(alice, status);
        expect(await principalWith({ Cookie: cookieOf(h1.id) })).to.eq(null);
        expect(await issuer.restore(h2.id)).to.eq(null);
      });
    }

    it('an impersonation session gives the target with authn.impersonator', async () => {
      const h = await issuer.issue(bob, FACTS({ impersonator: alice }));
      await issuer.set(h, IMPERSONATION_BLOCK, { startedAt: new Date().toISOString() });
      const p = await principalWith({ Cookie: cookieOf(h.id) });
      expect(p).to.include({ type: 'user', id: bob.id });
      expect(p?.authn?.impersonator).to.deep.eq({ type: 'user', id: alice.id });
    });

    it('a banned impersonator ends the impersonation and every session of the impersonator', async () => {
      const own = await issuer.issue(alice, FACTS());
      const h = await issuer.issue(bob, FACTS({ impersonator: alice }));
      await issuer.set(h, IMPERSONATION_BLOCK, { startedAt: new Date().toISOString() });
      const bobOwn = await issuer.issue(bob, FACTS());
      s.identities.setStatus(alice, { banned: true });
      expect(await principalWith({ Cookie: cookieOf(h.id) })).to.eq(null);
      expect(await issuer.restore(h.id)).to.eq(null);
      expect(await issuer.restore(own.id), "the impersonator's own session").to.eq(null);
      expect(await issuer.restore(bobOwn.id), "the target's own session is not touched").to.not.eq(null);
    });

    it('an expired impersonation yields no principal and revokes nothing else', async () => {
      const own = await issuer.issue(alice, FACTS());
      const h = await issuer.issue(bob, FACTS({ impersonator: alice }));
      await issuer.set(h, IMPERSONATION_BLOCK, { startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() });
      expect(await principalWith({ Cookie: cookieOf(h.id) })).to.eq(null);
      expect(await issuer.restore(own.id)).to.not.eq(null);
    });

    it('a store error fails the request (500), never a silent anonymous', async () => {
      const h = await issuer.issue(alice, FACTS());
      const stub = sinon.stub(issuer, 'restore').rejects(new Error('store down'));
      try {
        const res = await probe({ Cookie: cookieOf(h.id) });
        expect(res.status).to.eq(500);
        expect(res.ran).to.eq(false);
      } finally {
        stub.restore();
      }
    });

    it('an IdentityStore error in the session resolver fails the request (500)', async () => {
      const h = await issuer.issue(alice, FACTS());
      const stub = sinon.stub(s.identities, 'status').rejects(new Error('users db down'));
      try {
        const res = await probe({ Cookie: cookieOf(h.id) });
        expect(res.status).to.eq(500);
        expect(res.ran).to.eq(false);
      } finally {
        stub.restore();
      }
    });
  });

  describe('credentials', () => {
    it('an active session ignores a bearer header', async () => {
      const h = await issuer.issue(alice, FACTS());
      const token = tokenFor(bob);
      const p = await principalWith({ Cookie: cookieOf(h.id), Authorization: `Bearer ${token}` });
      expect(p?.id).to.eq(alice.id);
      expect(s.tokenStrategy.verifyCalls).to.have.length(0);
    });

    it('a pending session plus a valid bearer gives the token principal', async () => {
      const h = await issuer.issue(alice, FACTS({ assurance: 'aal1', mfa: [] }), { pending: { steps: ['totp'] } });
      const token = tokenFor(bob);
      const res = await probe({ Cookie: cookieOf(h.id), Authorization: `Bearer ${token}` });
      expect(res.body.session).to.deep.eq({ state: 'pending' });
      expect(res.body.principal).to.include({ id: bob.id, source: 'token' });
    });

    it('a bearer token gives its principal with ceiling.roles and the profile attribute, no-store, ctx from ClientIp', async () => {
      const token = tokenFor(alice, { ceiling: { roles: ['reader'] }, attributes: { profile: 'p1' } });
      const res = await probe({ Authorization: `Bearer ${token}`, 'User-Agent': 'probe-agent' });
      const p = res.body.principal;
      expect(p).to.include({ type: 'user', id: alice.id, source: 'token' });
      expect(p?.ceiling).to.deep.eq({ roles: ['reader'] });
      expect(p?.attributes?.profile).to.eq('p1');
      expect(p?.authn).to.include({ method: 'token', strategy: 'token' });
      expect(res.headers['cache-control']).to.eq('no-store');
      const ctx = s.ctxs.at(-1)!;
      expect(ctx.purpose).to.eq('request');
      expect(ctx.ip).to.eq(res.body.clientIp);
      expect(ctx.userAgent).to.eq('probe-agent');
      expect(ctx.now).to.be.instanceOf(Date);
      expect(s.throttle.attempts.at(-1)?.ctx.ip).to.eq(res.body.clientIp);
    });

    it('an agent token gives an agent principal acting for its owner', async () => {
      const agentId = randomUUID();
      const token = `spt_${randomBytes(12).toString('base64url')}`;
      s.tokens.set(token, { ok: true, identity: { type: 'agent', id: agentId }, method: 'token', ceiling: { permissions: ['file:read'], reason: 'out_of_scope' }, delegation: { onBehalfOf: alice, mode: 'inherit' } });
      const p = await principalWith({ Authorization: `Bearer ${token}` });
      expect(p).to.include({ type: 'agent', id: agentId, delegation: 'inherit' });
      expect(p?.onBehalfOf).to.deep.eq({ type: 'user', id: alice.id });
      expect(p?.ceiling).to.deep.eq({ permissions: ['file:read'], reason: 'out_of_scope' });
    });

    it('a lowercase bearer scheme is accepted', async () => {
      const token = tokenFor(alice);
      expect((await principalWith({ Authorization: `bearer ${token}` }))?.id).to.eq(alice.id);
    });

    it('x-api-key gives a bearer credential', async () => {
      const token = tokenFor(alice);
      expect((await principalWith({ 'X-Api-Key': token }))?.id).to.eq(alice.id);
      expect(s.tokenStrategy.verifyCalls.at(-1)).to.deep.eq({ kind: 'bearer', token });
    });

    it('a repeated Authorization, Proxy-Authorization or api-key header answers 400 before any strategy runs, the action does not run', async () => {
      const token = tokenFor(alice);
      const repeats: Record<string, string | string[]>[] = [{ Authorization: [`Bearer ${token}`, `Bearer ${token}`] }, { 'Proxy-Authorization': ['Basic a', 'Basic b'] }, { 'X-Api-Key': [token, token] }, { Authorization: ['Bearer other', 'Bearer other'], 'X-Api-Key': token }];
      for (const headers of repeats) {
        const res = await probe(headers);
        expect(res.status, JSON.stringify(headers)).to.eq(400);
        expect(res.ran).to.eq(false);
        expect(JSON.stringify(res.body)).to.match(/the (authorization|proxy-authorization|x-api-key) header was sent more than once/).and.not.include(token);
      }
      expect(s.tokenStrategy.verifyCalls).to.have.length(0);
    });

    it('a malformed Authorization bearer with the token prefix stops resolution: our x-api-key does not answer', async () => {
      const good = tokenFor(alice);
      for (const authorization of [`Bearer ${good} extra`, `Bearer spt_bad!value`]) {
        expect(await principalWith({ Authorization: authorization, 'X-Api-Key': good }), String(authorization)).to.eq(null);
      }
      expect(s.tokenStrategy.verifyCalls.map((c) => (c as { token: string }).token)).to.deep.eq([`${good} extra`, 'spt_bad!value']);
      expect((await principalWith({ Authorization: 'Bearer ', 'X-Api-Key': good }))?.id, 'an empty bearer is no credential').to.eq(alice.id);
    });

    it('a malformed Authorization header reads as no credentials', async () => {
      for (const value of ['Bearer', 'Bearer ', 'Basic dXNlcjpwYXNz', 'Bearer a b', 'Bearerx abc']) {
        expect(await principalWith({ Authorization: value }), value).to.eq(null);
      }
      expect(s.tokenStrategy.verifyCalls).to.have.length(0);
    });

    it('a three-part bearer with typ spinajs-client+jwt is a jws-assertion for the key resolver', async () => {
      const assertion = jwsOf('spinajs-client+jwt');
      s.jws.set(assertion, { ok: true, identity: alice, method: 'jws', ceiling: { permissions: ['file:read'] } });
      const p = await principalWith({ Authorization: `Bearer ${assertion}` });
      expect(p).to.include({ id: alice.id });
      expect(p?.ceiling).to.deep.eq({ permissions: ['file:read'] });
      expect(s.keyStrategy.verifyCalls.at(-1)).to.deep.eq({ kind: 'jws-assertion', jws: assertion });
      expect(s.tokenStrategy.verifyCalls).to.have.length(0);
    });

    it('other three-part bearer values are bearer (JWT) for the token resolver', async () => {
      const jwt = jwsOf('JWT');
      s.tokens.set(jwt, { ok: true, identity: alice, method: 'jwt' });
      expect((await principalWith({ Authorization: `Bearer ${jwt}` }))?.id).to.eq(alice.id);
      expect(s.tokenStrategy.verifyCalls.at(-1)).to.deep.eq({ kind: 'bearer', token: jwt });
      expect(s.keyStrategy.verifyCalls).to.have.length(0);
    });

    it('a rejected bearer stops resolution: no other credential and no session answers', async () => {
      const good = tokenFor(alice);
      expect(await principalWith({ Authorization: 'Bearer spt_unknown', 'X-Api-Key': good })).to.eq(null);
      const h = await issuer.issue(alice, FACTS({ assurance: 'aal1', mfa: [] }), { pending: { steps: ['totp'] } });
      expect(await principalWith({ Cookie: cookieOf(h.id), Authorization: 'Bearer spt_unknown' })).to.eq(null);
      expect(s.tokenStrategy.verifyCalls.map((c) => (c as { token: string }).token)).to.deep.eq(['spt_unknown', 'spt_unknown']);
    });

    it('a rejected assertion, a rejected signature and a throttled bearer stop resolution too', async () => {
      const good = tokenFor(alice);
      expect(await principalWith({ Authorization: `Bearer ${jwsOf('spinajs-client+jwt', 'unknown')}`, 'X-Api-Key': good })).to.eq(null);
      expect(await principalWith({ ...sigHeaders('sig=:unknown:'), 'X-Api-Key': good })).to.eq(null);
      expect(s.keyStrategy.verifyCalls.map((c) => c.kind)).to.deep.eq(['jws-assertion', 'http-signature']);
      s.throttle.refuse(3);
      expect(await principalWith({ Authorization: `Bearer ${good}` }), 'throttled').to.eq(null);
      expect(s.tokenStrategy.verifyCalls).to.have.length(0);
      expect(last.asked).to.have.length(0);
    });

    it('an opaque bearer of another service gives no credentials: no strategy runs and no failure counts', async () => {
      const attempts = s.throttle.attempts.length;
      expect(await principalWith({ Authorization: 'Bearer telemetry-0123456789abcdef' })).to.eq(null);
      expect(await principalWith({ Authorization: 'Bearer a.b' })).to.eq(null);
      expect(s.tokenStrategy.verifyCalls).to.have.length(0);
      expect(s.keyStrategy.verifyCalls).to.have.length(0);
      expect(s.throttle.attempts.length, 'nothing counted').to.eq(attempts);
    });

    it('an x-api-key value without authn.token.prefix gives no credentials; with an opaque bearer, our x-api-key authenticates', async () => {
      const attempts = s.throttle.attempts.length;
      expect(await principalWith({ 'X-Api-Key': 'telemetry-0123456789abcdef' })).to.eq(null);
      expect(await principalWith({ 'X-Api-Key': jwsOf('JWT') })).to.eq(null);
      expect(s.tokenStrategy.verifyCalls).to.have.length(0);
      expect(s.throttle.attempts.length, 'nothing counted').to.eq(attempts);
      const token = tokenFor(alice);
      expect((await principalWith({ Authorization: 'Bearer telemetry-0123456789abcdef', 'X-Api-Key': token }))?.id).to.eq(alice.id);
      expect(s.tokenStrategy.verifyCalls).to.deep.eq([{ kind: 'bearer', token }]);
    });

    it('an anonymous request stays cacheable', async () => {
      const res = await probe();
      expect(res.body.principal).to.eq(null);
      expect(res.body.session).to.eq(null);
      expect(res.headers['cache-control']).to.not.eq('no-store');
    });
  });

  describe('signature headers', () => {
    const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };

    it('signature headers give an http-signature credential with the public origin target, lower-case headers and no body', async () => {
      const sig = `sig=:${randomBytes(8).toString('base64')}:`;
      s.signatures.set(sig, { ok: true, identity: alice, method: 'http-signature', ceiling: { permissions: ['x:read'] } });
      const res = await probe(sigHeaders(sig), { query: '?a=1&b=two' });
      expect(res.body.principal).to.include({ id: alice.id });
      const c = s.keyStrategy.verifyCalls.at(-1) as { kind: string; request: SignedRequest };
      expect(c.kind).to.eq('http-signature');
      expect(c.request.method).to.eq('GET');
      expect(c.request.targetUri).to.eq(`${PUBLIC_ORIGIN}/${AUTHN_PROBE_PATH}?a=1&b=two`);
      expect(c.request.headers.signature).to.eq(sig);
      expect(c.request.headers['x-extra']).to.eq('Mixed-Case');
      expect(Object.keys(c.request.headers).every((k) => k === k.toLowerCase())).to.eq(true);
      expect(c.request.body).to.eq(undefined);
    });

    it('Signature and a covered field sent on several lines reach the strategy joined, as RFC 9421 §2.1 signs them', async () => {
      const sig = `sig=:${randomBytes(8).toString('base64')}:`;
      const joined = `${sig}, other=:AAAA:`;
      s.signatures.set(joined, { ok: true, identity: alice, method: 'http-signature' });
      const res = await probe({ ...sigHeaders(sig), Signature: [sig, 'other=:AAAA:'], 'X-Extra': ['a', 'b'] });
      expect((res.body as { principal: object }).principal).to.include({ id: alice.id });
      const c = s.keyStrategy.verifyCalls.at(-1) as { request: SignedRequest };
      expect(c.request.headers.signature).to.eq(joined);
      expect(c.request.headers['x-extra']).to.eq('a, b');
    });

    it('a JSON body reaches the strategy as the exact raw bytes', async () => {
      const sig = `sig=:${randomBytes(8).toString('base64')}:`;
      s.signatures.set(sig, { ok: true, identity: alice, method: 'http-signature' });
      const raw = '{"b":2,  "a":"\\u00e9"}';
      const res = await probe({ ...sigHeaders(sig), 'Content-Type': 'application/json' }, { method: 'POST', body: raw });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      const c = s.keyStrategy.verifyCalls.at(-1) as { request: SignedRequest };
      expect(c.request.method).to.eq('POST');
      expect(Buffer.from(c.request.body!).toString('utf8')).to.eq(raw);
    });

    it('a body without raw bytes never verifies as body-less: the strategy gets bytes no client signed', async () => {
      const sig = `sig=:${randomBytes(8).toString('base64')}:`;
      s.signatures.set(sig, { ok: true, identity: alice, method: 'http-signature' });
      await probe(sigHeaders(sig, FORM), { method: 'POST', body: 'a=1' });
      const c = s.keyStrategy.verifyCalls.at(-1) as { request: SignedRequest };
      expect(c.request.body, 'a body is passed').to.be.instanceOf(Uint8Array);
      expect(c.request.body!.length).to.be.greaterThan(0);
      expect(Buffer.from(c.request.body!).toString('utf8')).to.not.eq('a=1');
      await probe(sigHeaders(sig, FORM), { method: 'POST', body: 'a=1' });
      const again = s.keyStrategy.verifyCalls.at(-1) as { request: SignedRequest };
      expect(Buffer.from(again.request.body!).equals(Buffer.from(c.request.body!)), 'not a fixed value').to.eq(false);
    });

    it('without authn.http.publicOrigin signature headers give no credentials', async () => {
      const sig = `sig=:${randomBytes(8).toString('base64')}:`;
      s.signatures.set(sig, { ok: true, identity: alice, method: 'http-signature' });
      app.config.set('authn.http.publicOrigin', null);
      try {
        expect(await principalWith(sigHeaders(sig))).to.eq(null);
        expect(s.keyStrategy.verifyCalls).to.have.length(0);
      } finally {
        app.config.set('authn.http.publicOrigin', PUBLIC_ORIGIN);
      }
    });

    it('signature headers win over a bearer header', async () => {
      const sig = `sig=:${randomBytes(8).toString('base64')}:`;
      s.signatures.set(sig, { ok: true, identity: alice, method: 'http-signature' });
      const token = tokenFor(bob);
      expect((await principalWith({ ...sigHeaders(sig), Authorization: `Bearer ${token}` }))?.id).to.eq(alice.id);
      expect(s.tokenStrategy.verifyCalls).to.have.length(0);
    });

    it('an absolute-form request target gives no credentials', async () => {
      const sig = `sig=:${randomBytes(8).toString('base64')}:`;
      s.signatures.set(sig, { ok: true, identity: alice, method: 'http-signature' });
      const token = tokenFor(alice);
      const res = await app.send(`${app.origin}/${AUTHN_PROBE_PATH}`, { headers: { ...sigHeaders(sig), Authorization: `Bearer ${token}` } });
      expect(res.status).to.eq(200);
      expect(res.body).to.have.property('principal', null);
      expect(s.keyStrategy.verifyCalls).to.have.length(0);
      expect(s.tokenStrategy.verifyCalls).to.have.length(0);
    });

    it('a malformed publicOrigin set at runtime fails only signed requests, not anonymous ones', async () => {
      setPastSchema(app.config, 'authn.http.publicOrigin', 'not an origin');
      try {
        expect((await probe()).status).to.eq(200);
        const sig = `sig=:${randomBytes(8).toString('base64')}:`;
        expect((await probe(sigHeaders(sig))).status).to.eq(500);
      } finally {
        app.config.set('authn.http.publicOrigin', PUBLIC_ORIGIN);
      }
    });
  });

  describe('the order of the resolvers', () => {
    const P: Principal = { type: 'user', id: 'from-the-app', authenticated: true, source: 'token', attributes: { tier: 'gold' } };

    it('is ascending, not that of registration; the first answer that is not undefined wins, null included', async () => {
      const token = tokenFor(alice);
      expect((await principalWith({ Authorization: `Bearer ${token}` }))?.id).to.eq(alice.id);
      expect([first.asked.length, last.asked.length]).to.deep.eq([1, 0]);
      expect(s.tokenStrategy.verifyCalls).to.have.length(1);

      first.answer = null;
      expect(await principalWith({ Authorization: `Bearer ${token}` })).to.eq(null);
      expect([first.asked.length, last.asked.length]).to.deep.eq([2, 0]);
      expect(s.tokenStrategy.verifyCalls).to.have.length(1);
    });

    it('a principal is written on the request as the resolver gives it, with no-store', async () => {
      first.answer = P;
      const res = await probe();
      expect(res.body.principal).to.deep.include({ id: P.id, attributes: P.attributes });
      expect(first.asked[0].req.storage.AuthnPrincipal).to.eq(P);
      expect(res.headers['cache-control']).to.eq('no-store');
    });

    it('no session and no credentials leave the request to a resolver after the built-in ones; a pending session does not', async () => {
      last.answer = P;
      expect((await principalWith())?.id).to.eq(P.id);
      expect(last.asked.map((a) => a.credentials)).to.deep.eq([null]);

      const h = await issuer.issue(alice, FACTS({ assurance: 'aal1', mfa: [] }), { pending: { steps: ['totp'] } });
      expect(await principalWith({ Cookie: cookieOf(h.id) })).to.eq(null);
      expect(last.asked).to.have.length(1);
    });

    it('each credential resolver leaves credentials of another kind to the next', async () => {
      await probe();
      const { req } = first.asked[0];
      const ctx: AuthnContext = { now: new Date(), purpose: 'request' };
      expect(await resolvers.find((r) => r instanceof KeyPrincipalResolver)!.resolve(req, { kind: 'bearer', token: tokenFor(alice) }, ctx)).to.eq(undefined);
      expect(await resolvers.find((r) => r instanceof TokenPrincipalResolver)!.resolve(req, { kind: 'jws-assertion', jws: jwsOf('spinajs-client+jwt') }, ctx)).to.eq(undefined);
      expect([...s.keyStrategy.verifyCalls, ...s.tokenStrategy.verifyCalls]).to.deep.eq([]);
    });

    it('they get the credentials of the first extractor that answers, which are stored nowhere on the request', async () => {
      const [token, other] = [tokenFor(alice), tokenFor(bob)];
      expect((await principalWith({ Authorization: `Bearer ${token}`, 'X-Api-Key': other }))?.id).to.eq(alice.id);
      expect(first.asked.map((a) => a.credentials)).to.deep.eq([{ kind: 'bearer', token }]);
      expect(inspect(first.asked[0].req.storage, { depth: null })).to.not.contain(token);
    });

    it('the extractors are asked in ascending order too, not that of registration', async () => {
      const [token, own] = [tokenFor(alice), tokenFor(bob)];
      extractor.answer = { kind: 'bearer', token: own };
      expect((await principalWith({ Authorization: `Bearer ${token}` }))?.id).to.eq(bob.id);
      expect(first.asked.map((a) => a.credentials)).to.deep.eq([{ kind: 'bearer', token: own }]);
    });

    it('a session that yields nothing asks the store about its users only, and ends the sessions of a refused one', async () => {
      const own = await issuer.issue(alice, FACTS());
      s.identities.setStatus(alice, { banned: true });
      const status = sinon.spy(s.identities, 'status');
      try {
        const vouched = await issuer.issue({ type: 'service', id: 's1' }, FACTS({ impersonator: { type: 'agent', id: 'a1' } }));
        await issuer.set(vouched, IMPERSONATION_BLOCK, { startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() });
        expect(await principalWith({ Cookie: cookieOf(vouched.id) })).to.eq(null);
        expect(status.args).to.deep.eq([]);
        expect(await issuer.restore(own.id)).to.not.eq(null);

        const agent = await issuer.issue({ type: 'agent', id: 'a2' }, FACTS({ impersonator: alice }));
        await issuer.set(agent, IMPERSONATION_BLOCK, { startedAt: new Date().toISOString() });
        expect(await principalWith({ Cookie: cookieOf(agent.id) })).to.eq(null);
        expect(new Set(status.args.map(([id]) => id.type))).to.deep.eq(new Set(['user']));
        expect(await issuer.restore(own.id)).to.eq(null);
      } finally {
        status.restore();
      }
    });
  });

  describe('CSRF guard and the session cookie name', () => {
    it('the guard refuses a cross-origin POST carrying the cookie name AuthnMiddleware reads', async () => {
      const h = await issuer.issue(alice, FACTS());
      const refused = await probe({ Cookie: cookieOf(h.id), Origin: 'https://evil.example.net' }, { method: 'POST', body: {} });
      expect(refused.status).to.eq(403);
      expect(refused.ran).to.eq(false);
      const own = await probe({ Cookie: cookieOf(h.id), Origin: app.origin }, { method: 'POST', body: {} });
      expect(own.body.principal?.id).to.eq(alice.id);
    });
  });
});

describe('AuthnMiddleware at boot', function () {
  this.timeout(30000);

  afterEach(disposeTestApps);

  it('refuses an authn.http.publicOrigin the schema cannot judge', async () => {
    await expect(startHttpApp({ controllers: [], authn: { http: { publicOrigin: 'https://api.example.test:99999' } } })).to.be.rejectedWith(InvalidOption, 'authn.http.publicOrigin');
  });
});
