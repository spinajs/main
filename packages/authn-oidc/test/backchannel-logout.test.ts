/** OpenID Back-Channel Logout 1.0 receiver under the core's real service, over the fake IdP's JWKS. */
import 'mocha';
import { expect } from 'chai';
import { disposeTestApps } from '@spinajs/testing';
import type { Response } from '@spinajs/http';
import type { IdentityRef, SessionHandle } from '@spinajs/authn/contracts';

import { OidcBackchannelLogout } from '../src/backchannel-logout.js';
import { mapClaims } from '../src/claims.js';
import { OidcController } from '../src/controllers/OidcController.js';
import { BackchannelForm } from '../src/dto.js';
import { FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';
import { useRecordedLog } from './support/recorded-log.js';
import { headerOf } from './support/responses.js';
import { world } from './support/world.js';
import type { World } from './support/world.js';

const STRATEGY = 'oidc:corp';
const INVALID = { error: 'invalid_request' };

const alive = async (w: World, h: SessionHandle): Promise<boolean> => (await w.sessions.restore(h.id)) !== null;

describe('authn-oidc back-channel logout', function () {
  this.timeout(30000);
  let w: World;
  let receiver: OidcBackchannelLogout;
  let alice: IdentityRef;
  let bob: IdentityRef;

  beforeEach(async () => {
    w = await world();
    receiver = await w.app.resolve(OidcBackchannelLogout);
    alice = w.identities.add({ login: 'alice' });
    bob = w.identities.add({ login: 'bob' });
    await w.links.link(alice, { provider: STRATEGY, subject: 'kc-alice' });
    await w.links.link(bob, { provider: STRATEGY, subject: 'kc-bob' });
  });

  afterEach(disposeTestApps);

  const receiveForm = (form: unknown, provider = 'corp'): Promise<Response> => {
    const now = new Date();
    return receiver.receive(provider, form, now, { now, purpose: 'request' });
  };
  const receive = (token: unknown, provider?: string): Promise<Response> => receiveForm({ logout_token: token }, provider);

  it('maps the ID token sid onto the external subject', () => {
    const mapping = { subject: 'sub', email: null, emailVerified: null, name: null, groups: null } as const;
    expect(mapClaims(STRATEGY, mapping, { sub: 'kc-1', sid: 'idp-1' }).sid).to.eq('idp-1');
    expect(mapClaims(STRATEGY, mapping, { sub: 'kc-1' })).to.not.have.property('sid');
    expect(mapClaims(STRATEGY, mapping, { sub: 'kc-1', sid: 7 })).to.not.have.property('sid');
  });

  it('an OIDC login with sid stores facts.external of the provider and sid', async () => {
    const h = await w.signIn('kc-alice', 'idp-1');
    expect({ ...(await w.sessions.restore(h.id))?.facts.external }).to.deep.eq({ provider: STRATEGY, sid: 'idp-1' });
  });

  it('a valid logout_token with sid revokes exactly the sessions with that sid and answers 200 with Cache-Control: no-store', async () => {
    const a1 = await w.signIn('kc-alice', 'idp-1');
    const a2 = await w.signIn('kc-alice', 'idp-1');
    const a3 = await w.signIn('kc-alice', 'idp-2');
    const b1 = await w.signIn('kc-bob', 'idp-3');
    const answer = await receive(await w.idp.logoutToken({ sid: 'idp-1', sub: 'kc-alice' }));
    expect(answer.statusCode).to.eq(200);
    expect(headerOf(answer, 'Cache-Control')).to.eq('no-store');
    expect(answer.data).to.eq(undefined);
    expect(await alive(w, a1)).to.eq(false);
    expect(await alive(w, a2)).to.eq(false);
    expect(await alive(w, a3), 'another sid of the same identity').to.eq(true);
    expect(await alive(w, b1), 'another identity').to.eq(true);
  });

  it('with sub only, revokes every session of the identity linked to that provider subject', async () => {
    const a1 = await w.signIn('kc-alice', 'idp-1');
    const a2 = await w.signIn('kc-alice');
    const a3 = await w.passwordSession(alice);
    const b1 = await w.signIn('kc-bob', 'idp-3');
    const answer = await receive(await w.idp.logoutToken({ sub: 'kc-alice' }));
    expect(answer.statusCode).to.eq(200);
    for (const h of [a1, a2, a3]) expect(await alive(w, h)).to.eq(false);
    expect(await alive(w, b1)).to.eq(true);
  });

  it('a sub that is linked to no identity answers 200 and revokes nothing', async () => {
    const a1 = await w.signIn('kc-alice', 'idp-1');
    const answer = await receive(await w.idp.logoutToken({ sub: 'kc-nobody' }));
    expect(answer.statusCode).to.eq(200);
    expect(await alive(w, a1)).to.eq(true);
  });

  it('an unknown sid answers 200 and revokes nothing', async () => {
    const a1 = await w.signIn('kc-alice', 'idp-1');
    const b1 = await w.signIn('kc-bob', 'idp-3');
    const answer = await receive(await w.idp.logoutToken({ sid: 'idp-unknown' }));
    expect(answer.statusCode).to.eq(200);
    expect(headerOf(answer, 'Cache-Control')).to.eq('no-store');
    expect(await alive(w, a1)).to.eq(true);
    expect(await alive(w, b1)).to.eq(true);
  });

  const refusals: [string, (idp: FakeIdp) => Promise<string>][] = [
    ['missing events', (idp) => idp.logoutToken({ sid: 'idp-1', events: undefined })],
    ['events without the back-channel logout member', (idp) => idp.logoutToken({ sid: 'idp-1', events: { 'http://schemas.openid.net/event/other': {} } })],
    ['contains nonce', (idp) => idp.logoutToken({ sid: 'idp-1', nonce: 'n-0123456789' })],
    ['wrong aud', (idp) => idp.logoutToken({ sid: 'idp-1', aud: 'another-client' })],
    ['wrong iss', (idp) => idp.logoutToken({ sid: 'idp-1', iss: 'https://evil.example.test/realms/corp' })],
    ['iat beyond the clock skew', (idp) => idp.logoutToken({ sid: 'idp-1', iat: Math.floor(Date.now() / 1000) + 3600, exp: Math.floor(Date.now() / 1000) + 7200 })],
    ['expired', (idp) => idp.logoutToken({ sid: 'idp-1', iat: Math.floor(Date.now() / 1000) - 7200, exp: Math.floor(Date.now() / 1000) - 3600 })],
    ['no jti', (idp) => idp.logoutToken({ sid: 'idp-1', jti: undefined })],
    ['neither sub nor sid', (idp) => idp.logoutToken({})],
    ['typed as another JWT', (idp) => idp.logoutToken({ sid: 'idp-1' }, { header: { typ: 'at+jwt' } })],
    [
      'bad signature',
      async (idp) => {
        const other = await FakeIdp.create(FAKE_ISSUER, ['RS256']);
        return idp.logoutToken({ sid: 'idp-1' }, { key: other.keys[0], header: { kid: idp.keys[0].kid } });
      },
    ],
  ];
  for (const [label, token] of refusals) {
    it(`refuses a logout token with ${label}: 400 invalid_request, nothing revoked`, async () => {
      const a1 = await w.signIn('kc-alice', 'idp-1');
      const answer = await receive(await token(w.idp));
      expect(answer.statusCode).to.eq(400);
      expect(answer.data).to.deep.eq(INVALID);
      expect(await alive(w, a1)).to.eq(true);
    });
  }

  it('accepts a logout token without exp for five minutes after its iat', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await receive(await w.idp.logoutToken({ sid: 'idp-1', iat: now - 200, exp: undefined }))).statusCode).to.eq(200);
    expect((await receive(await w.idp.logoutToken({ sid: 'idp-1', iat: now - 400, exp: undefined }))).statusCode).to.eq(400);
  });

  it('a replayed jti answers 400 the second time', async () => {
    const token = await w.idp.logoutToken({ sid: 'idp-1' });
    expect((await receive(token)).statusCode).to.eq(200);
    const a1 = await w.signIn('kc-alice', 'idp-1');
    const again = await receive(token);
    expect(again.statusCode).to.eq(400);
    expect(again.data).to.deep.eq(INVALID);
    expect(await alive(w, a1), 'the replay revokes nothing').to.eq(true);
  });

  describe('the log', () => {
    const log = useRecordedLog();
    const ofLogout = () => log().filter((l) => l.includes('back-channel logout for corp'));

    it('an unknown crit member is refused with a fixed message', async () => {
      const [, payload, signature] = (await w.idp.logoutToken({ sid: 'idp-1' })).split('.');
      const header = Buffer.from(JSON.stringify({ alg: 'RS256', crit: ['x\ny'], 'x\ny': true })).toString('base64url');
      expect((await receive(`${header}.${payload}.${signature}`)).statusCode).to.eq(400);
      expect(ofLogout()).to.have.length(1);
      expect(ofLogout()[0]).to.contain('token refused: header not supported').and.not.contain('Extension').and.not.match(/x(\n|\\n)y/);
    });

    it('names the check that refused a token, and of a failing store only the class of its error', async () => {
      expect((await receive(await w.idp.logoutToken({ sid: 'idp-1', aud: 'another-client' }))).statusCode).to.eq(400);
      expect(ofLogout()).to.have.length(1);
      expect(ofLogout()[0]).to.contain('refused').and.contain('aud');

      w.sessions.revokeByExternal = () => Promise.reject(new TypeError('redis://user:pw@cache', { cause: new Error('the cause') }));
      expect((await receive(await w.idp.logoutToken({ sid: 'idp-1' }))).statusCode).to.eq(400);
      expect(ofLogout()).to.have.length(2);
      expect(ofLogout()[1]).to.contain('failed: TypeError');
      expect(log().join('\n')).to.not.contain('redis').and.not.contain('the cause');
    });
  });

  it('refuses a missing or non-string logout_token, an unknown provider and a body that is no form', async () => {
    expect((await receiveForm({})).statusCode).to.eq(400);
    expect((await receiveForm(undefined)).statusCode).to.eq(400);
    expect((await receive(['a', 'b'])).statusCode).to.eq(400);
    expect((await receive(await w.idp.logoutToken({ sid: 'idp-1' }), 'nope')).data).to.deep.eq(INVALID);
  });

  describe('POST /auth/oidc/:provider/backchannel-logout', () => {
    const IDP = { ip: '198.51.100.7' };

    it('reads logout_token from the form body and revokes the sid', async () => {
      const a1 = await w.signIn('kc-alice', 'idp-1');
      const controller = await w.app.resolve(OidcController);
      const res = await controller.backchannelLogout('corp', new BackchannelForm({ logout_token: await w.idp.logoutToken({ sid: 'idp-1' }) }), IDP);
      expect(res.statusCode).to.eq(200);
      expect(await alive(w, a1)).to.eq(false);
    });
  });
});
