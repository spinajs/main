import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { AuthnThrottle, TokenService } from '@spinajs/authn/contracts';
import { MemoryTokenService, RecordingThrottle } from '@spinajs/authn-testing';

import { AuthnTokenRevocationController } from '../../src/v3/controllers/AuthnTokenRevocationController.js';
import { bind, startHttpApp } from './app.js';
import type { HttpAnswer, HttpApp } from './app.js';

const IP = '192.0.2.7';
const RETRY_AFTER = 37;
const OWNER = { type: 'user', id: 'u1' } as const;

describe('POST /auth/tokens/revoke (self-revocation by plaintext)', function () {
  this.timeout(30000);

  const tokens = new MemoryTokenService();
  const throttle = new RecordingThrottle();
  const revoke = sinon.spy(tokens, 'revokeByPlaintext');
  const asked = () => revoke.args.map(([raw]) => raw);
  let app: HttpApp;
  let live: string;

  /** A request of a client that holds nothing but the secret, from `ip` behind the trusted proxy. */
  const post = (body: unknown, ip = IP): Promise<HttpAnswer> =>
    app.send('/auth/tokens/revoke', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'mocha', 'X-Forwarded-For': ip }, body });
  const answerOf = ({ status, text, headers }: HttpAnswer) => ({ status, text, noStore: headers['cache-control'] === 'no-store', others: Object.keys(headers).sort() });
  const REVOKED = { status: 200, text: '{}', noStore: true };

  before(async () => {
    app = await startHttpApp({
      controllers: [AuthnTokenRevocationController],
      authn: { throttle: { service: 'RevocationThrottle' } },
      http: { trustProxy: 1 },
      register: (c) => {
        bind(c, TokenService, 'RevocationTokens', tokens);
        bind(c, AuthnThrottle, 'RevocationThrottle', throttle);
      },
    });
  });

  beforeEach(async () => {
    const now = new Date();
    const created = await tokens.create(OWNER, { name: 'ci', kind: 'pat', expiresAt: new Date(now.getTime() + 3_600_000) }, { now, purpose: 'request' });
    if (!created.ok) throw new Error(created.code);
    live = created.plaintext;
    revoke.resetHistory();
    throttle.attempts.length = 0;
  });

  after(() => app?.dispose());

  it('revokes a live token by its plaintext and answers 200 {} with no-store, for a caller without a session', async () => {
    expect(answerOf(await post({ token: live }))).to.deep.include(REVOKED);

    expect(await tokens.validate(live, { now: new Date(), purpose: 'request' })).to.deep.include({ ok: false, reason: 'revoked' });
    expect(asked()).to.deep.eq([live]);
    const ctx = revoke.firstCall.args[1];
    expect(ctx).to.deep.include({ ip: IP, userAgent: 'mocha', purpose: 'request' });
    expect(ctx.session, 'there is no session to name').to.eq(undefined);
  });

  it('answers the same for an unknown token and for one that is already revoked, and no header tells them apart', async () => {
    const first = answerOf(await post({ token: live }));
    expect(answerOf(await post({ token: live })), 'already revoked').to.deep.eq(first);
    expect(answerOf(await post({ token: 'spt_never-issued' })), 'unknown').to.deep.eq(first);
    expect(asked()).to.deep.eq([live, live, 'spt_never-issued']);
  });

  it('answers 200 {} without asking the service when the token is missing, blank, not a string or longer than 1024 characters', async () => {
    for (const body of ['[]', {}, { token: '' }, { token: 42 }, { token: null }, { token: [live] }, { token: { value: live } }, { token: 'x'.repeat(1025) }]) {
      expect(answerOf(await post(body)), JSON.stringify(body)).to.deep.include(REVOKED);
    }
    for (const call of [{}, { headers: { 'Content-Type': 'application/xml' }, body: '<a/>' }]) {
      expect(answerOf(await app.send('/auth/tokens/revoke', { method: 'POST', ...call })), JSON.stringify(call)).to.deep.include(REVOKED);
    }
    // The JSON parser refuses these before the route, so they are not counted either.
    const counted = throttle.attempts.length;
    for (const body of ['null', '"token=x"']) expect((await post(body)).status, body).to.eq(400);
    expect(throttle.attempts).to.have.length(counted);
    expect(asked()).to.deep.eq([]);
  });

  it('accepts a token of 1024 characters', async () => {
    const long = 'x'.repeat(1024);
    expect((await post({ token: long })).status).to.eq(200);
    expect(asked()).to.deep.eq([long]);
  });

  it("takes RFC 7009's token_type_hint and ignores it; any other field answers the same 200 {} and revokes nothing", async () => {
    expect(answerOf(await post({ token: live, id: 'abc', owner: OWNER }))).to.deep.include(REVOKED);
    expect(asked()).to.deep.eq([]);
    expect(answerOf(await post({ token: live, token_type_hint: 'access_token' }))).to.deep.include(REVOKED);
    expect(asked()).to.deep.eq([live]);
  });

  describe('throttle', () => {
    it('counts each request in the reset flow, one without a usable token too, keyed on the client ip alone, an IPv6 client on its /64', async () => {
      await post({ token: live });
      await post({});
      await post({}, '2001:db8::1');
      await post({}, '2001:db8::ffff');
      await post({}, '2001:db8:0:1::1');

      expect(throttle.attempts.map(({ keys, flow }) => ({ keys, flow }))).to.deep.eq([IP, IP, '2001:db8::/64', '2001:db8::/64', '2001:db8:0:1::/64'].map((value) => ({ keys: [{ kind: 'ip', value }], flow: 'reset' })));
    });

    it('a refused attempt answers 429 with Retry-After without asking the service; the next one is served', async () => {
      throttle.refuse(RETRY_AFTER);
      const refused = await post({ token: live });
      expect(refused.status).to.eq(429);
      expect(refused.headers).to.include({ 'retry-after': String(RETRY_AFTER), 'cache-control': 'no-store' });
      expect(refused.body).to.deep.include({ error: 'throttled' });
      expect(refused.text).to.not.include(live);
      expect(asked()).to.deep.eq([]);

      expect(answerOf(await post({ token: live }))).to.deep.include(REVOKED);
      expect(asked()).to.deep.eq([live]);
    });
  });
});
