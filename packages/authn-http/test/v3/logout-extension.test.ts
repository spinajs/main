import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import type { Request } from '@spinajs/http';
import { MemoryTarget } from '@spinajs/log';
import { AuthnEventListener, IdentityStore, PrincipalFactory, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnFacts, IdentityRef, Session, SessionHandle } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory } from '@spinajs/authn-testing';

import { AuthnLogoutExtension } from '../../src/index.js';
import { AuthnLoginController } from '../../src/v3/controllers/AuthnLoginController.js';
import { bind, startHttpApp } from './app.js';
import type { HttpAnswer, HttpApp, HttpCall } from './app.js';

const END_SESSION = 'https://idp.example.test/realms/corp/logout?client_id=canvas&post_logout_redirect_uri=https%3A%2F%2Fapp.example.test%2F';
const NAVIGATE = { 'Sec-Fetch-Mode': 'navigate' };
const FACTS: AuthnFacts = { method: 'oidc', strategy: 'oidc:corp', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), external: { provider: 'oidc:corp', sid: 'idp-1' } };

type Answer = { redirect?: string } | undefined;

describe('POST /auth/logout with logout extensions', function () {
  this.timeout(30000);

  let app: HttpApp;
  let sessions: MemorySessionIssuer;
  let events: RecordingEventListener;
  let alice: IdentityRef;
  let session: SessionHandle;

  /** An extension class that answers what `answer` gives, and notes what it got and what had happened by then. The list of the container holds one class per name. */
  function recording(answer: () => Answer, index: number) {
    const calls: { session: Session; req: Request; live: boolean; audited: string[] }[] = [];
    const name = `Extension${index}`;
    const type = {
      [name]: class extends AuthnLogoutExtension {
        public async afterLogout(ended: Session, req: Request): Promise<Answer> {
          calls.push({ session: ended, req, live: (await sessions.restore(ended.handle.id)) !== null, audited: events.all().map((e) => e.type) });
          return answer();
        }
      },
    }[name];
    return { calls, type };
  }

  /** An app with one extension per answer, in this order. */
  async function start(...answers: (() => Answer)[]) {
    const extensions = answers.map(recording);
    const identities = new FakeIdentityStore();
    sessions = new MemorySessionIssuer();
    events = new RecordingEventListener();
    alice = identities.add({ login: 'alice' });
    app = await startHttpApp({
      controllers: [AuthnLoginController],
      register: (c) => {
        bind(c, IdentityStore, 'LogoutIdentities', identities);
        bind(c, PrincipalFactory, 'LogoutPrincipals', new RecordingPrincipalFactory());
        bind(c, SessionIssuer, 'LogoutSessions', sessions);
        bind(c, AuthnEventListener, 'LogoutEvents', events);
        for (const { type } of extensions) c.register(type).as(AuthnLogoutExtension);
      },
    });
    session = await sessions.issue(alice, FACTS);
    return extensions;
  }

  const logout = (headers: HttpCall['headers'] = {}): Promise<HttpAnswer> => app.send('/auth/logout', { method: 'POST', headers: { Cookie: app.cookie(session.id), Origin: app.origin, ...headers } });

  const PLAIN = { status: 200, text: '', location: undefined };
  const answerOf = ({ status, text, headers }: HttpAnswer) => ({ status, text, location: headers.location });

  /** What every answer to a logout carries: the cleared cookie, Clear-Site-Data and no-store. */
  function expectSignedOut({ headers }: HttpAnswer): void {
    expect(headers).to.include({ 'clear-site-data': '"cache", "cookies", "storage"', 'cache-control': 'no-store' });
    expect(headers['set-cookie']).to.have.length(1);
    expect(headers['set-cookie']![0]).to.match(/^ssid=; Max-Age=0; Path=\/;/);
  }

  afterEach(() => app?.dispose());

  it('without an extension answers 200 with the cleared cookie, the site data header and no-store', async () => {
    await start();
    for (const headers of [{}, NAVIGATE]) {
      session = await sessions.issue(alice, FACTS);
      const res = await logout(headers);
      expect(answerOf(res)).to.deep.eq(PLAIN);
      expectSignedOut(res);
      expect(await sessions.restore(session.id)).to.eq(null);
    }
  });

  it('a navigation request gets 303 to the redirect, with the cleared cookie, the site data header and no-store', async () => {
    await start(() => ({ redirect: END_SESSION }));
    const res = await logout(NAVIGATE);
    expect(answerOf(res)).to.deep.include({ status: 303, location: END_SESSION });
    expectSignedOut(res);
  });

  it('a request that accepts text/html counts as a navigation', async () => {
    await start(() => ({ redirect: END_SESSION }));
    expect(answerOf(await logout({ accept: 'text/html,application/xhtml+xml;q=0.9' }))).to.deep.include({ status: 303, location: END_SESSION });
  });

  it('a script gets 200 { endSession } with the same cookie and headers', async () => {
    await start(() => ({ redirect: END_SESSION }));
    // An empty list sends no Accept line.
    for (const headers of [{ accept: [] }, { accept: 'application/json' }, { 'Sec-Fetch-Mode': 'cors' }] as HttpCall['headers'][]) {
      session = await sessions.issue(alice, FACTS);
      const res = await logout(headers);
      expect(answerOf(res), JSON.stringify(headers)).to.deep.eq({ status: 200, text: JSON.stringify({ endSession: END_SESSION }), location: undefined });
      expectSignedOut(res);
    }
  });

  it('revokes the session and audits the logout before any extension runs', async () => {
    const [extension] = await start(() => ({ redirect: END_SESSION }));
    await logout(NAVIGATE);
    expect(extension.calls).to.have.length(1);
    expect(extension.calls[0]).to.deep.include({ live: false, audited: ['logout'] });
    expect(events.all()).to.have.length(1);
    expect(events.all()[0]).to.deep.include({ type: 'logout', outcome: 'success', identity: alice });
  });

  it('hands the extension the ended session and the request it served', async () => {
    const [extension] = await start(() => undefined);
    await logout({ 'X-Forwarded-Host': 'app.example.test' });
    const [call] = extension.calls;
    expect(call.session).to.deep.include({ handle: session, identity: alice });
    expect(call.session.facts.external).to.deep.eq(FACTS.external);
    expect(call.req.originalUrl).to.eq('/auth/logout');
    expect(call.req.get('x-forwarded-host')).to.eq('app.example.test');
  });

  for (const [label, answer] of [
    ['nothing', undefined],
    ['an empty object', {}],
    ['an empty redirect', { redirect: '' }],
  ] as const) {
    it(`an extension that answers ${label} leaves the answer at 200`, async () => {
      const [extension] = await start(() => answer);
      expect(answerOf(await logout(NAVIGATE))).to.deep.eq(PLAIN);
      expect(extension.calls).to.have.length(1);
    });
  }

  it('the first redirect wins, and every extension still runs', async () => {
    const extensions = await start(
      () => undefined,
      () => ({ redirect: 'https://one.example.test/logout' }),
      () => ({ redirect: 'https://two.example.test/logout' }),
    );
    expect((await logout(NAVIGATE)).headers.location).to.eq('https://one.example.test/logout');
    expect(extensions.map((e) => e.calls.length)).to.deep.eq([1, 1, 1]);
  });

  describe('an extension that fails', () => {
    const failing = () => {
      throw new Error('idp lookup failed with secret-value');
    };

    it('does not fail the logout: the session stays revoked, the next extension still answers, and it is logged without its message', async () => {
      await start(failing, () => ({ redirect: END_SESSION }));
      const res = await logout(NAVIGATE);
      expect(answerOf(res)).to.deep.include({ status: 303, location: END_SESSION });
      expectSignedOut(res);
      expect(await sessions.restore(session.id)).to.eq(null);
      const logged = app.container.get(MemoryTarget)!.getRecords().map((r) => r.Variables);
      expect(logged.filter((v) => v.extension === 'Extension0')).to.have.length(1);
      expect(JSON.stringify(logged)).to.not.include('secret-value');
    });

    it('alone leaves the plain 200', async () => {
      await start(failing);
      expect(answerOf(await logout(NAVIGATE))).to.deep.eq(PLAIN);
    });
  });

  it('answers 401 without a session, revokes nothing and calls no extension', async () => {
    const [extension] = await start(() => ({ redirect: END_SESSION }));
    const revoke = sinon.spy(sessions, 'revoke');
    const res = await app.send('/auth/logout', { method: 'POST', headers: NAVIGATE });
    expect(res.status).to.eq(401);
    expect(res.body).to.deep.include({ error: 'unauthenticated' });
    expect(revoke.callCount).to.eq(0);
    expect(extension.calls).to.have.length(0);
    expect(events.all()).to.deep.eq([]);
  });
});
