import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import type { IContainer } from '@spinajs/di';
import { MemoryTarget } from '@spinajs/log';
import { InvalidArgument } from '@spinajs/exceptions';
import { ActionHook, ActionRefused } from '@spinajs/hooks';
import { RecordingActionHook, refusingHook } from '@spinajs/hooks/testing';
import { AuthnEventListener, AuthnThrottle, IdentityRegistrar, PasswordService } from '@spinajs/authn/contracts';
import type { AddressVerificationRequestResult, AuthnContext, IdentityRef, PasswordPolicyContext, PasswordViolation } from '@spinajs/authn/contracts';
import { FakeIdentityRegistrar, FakeIdentityStore, MemoryPasswordCredentialStore, RecordingEventListener, RecordingThrottle, ScriptedActionHook, fakeHash } from '@spinajs/authn-testing';

import { AuthnRegistrationController } from '../../src/v3/controllers/AuthnRegistrationController.js';
import { RegistrationMailHook } from '../../src/v3/registration-mail-hook.js';
import { bind, startHttpApp } from './app.js';
import type { HttpAnswer, HttpApp } from './app.js';

const IP = '192.0.2.7';
const RETRY_AFTER = 41;
const BODY = { login: 'newcomer', email: 'newcomer@example.test', password: 'Newcomer-Pass-6789' };
const TAKEN = { ...BODY, email: 'taken@example.test' };

/** The fakes of one app. The owner of TAKEN has an account; the password service is the part of it that the route calls. */
function fakes() {
  const identities = new FakeIdentityStore();
  const stored = new MemoryPasswordCredentialStore();
  const registrar = new FakeIdentityRegistrar(identities, stored, (password) => Promise.resolve(fakeHash(password)));
  const passwords = {
    check: sinon.stub<[string, PasswordPolicyContext?], Promise<readonly PasswordViolation[]>>().resolves([]),
    requestVerification: sinon.stub<[IdentityRef, AuthnContext], Promise<AddressVerificationRequestResult>>().resolves({ status: 'accepted' }),
    notifyAccountExists: sinon.stub<[IdentityRef, AuthnContext], Promise<void>>().resolves(),
  };
  return { identities, stored, register: sinon.spy(registrar, 'register'), registrar, passwords, owner: identities.add({ login: 'owner', email: TAKEN.email }), throttle: new RecordingThrottle(), events: new RecordingEventListener(), hook: new RecordingActionHook(['authn.registration']) };
}

describe('POST /auth/register', function () {
  this.timeout(30000);

  let app: HttpApp;
  let s: ReturnType<typeof fakes>;

  async function start(register: (c: IContainer) => void = () => undefined): Promise<void> {
    s = fakes();
    app = await startHttpApp({
      controllers: [AuthnRegistrationController],
      authn: { throttle: { service: 'RegistrationThrottle' } },
      http: { trustProxy: 1 },
      register: (c) => {
        bind(c, IdentityRegistrar, 'RegistrationRegistrar', s.registrar);
        bind(c, PasswordService, 'RegistrationPasswords', s.passwords);
        bind(c, AuthnThrottle, 'RegistrationThrottle', s.throttle);
        bind(c, AuthnEventListener, 'RegistrationEvents', s.events);
        bind(c, ActionHook, 'RegistrationHook', s.hook);
        register(c);
      },
    });
  }

  /** A request of a client without a session, from `ip` behind the trusted proxy. */
  const post = (body: unknown, ip = IP): Promise<HttpAnswer> =>
    app.send('/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'mocha', 'X-Forwarded-For': ip }, body });

  const answerOf = ({ status, body, headers }: HttpAnswer) => ({ status, body, noStore: headers['cache-control'] === 'no-store', retryAfter: headers['retry-after'] });
  const ACCEPTED = { status: 202, body: { status: 'accepted' }, noStore: true, retryAfter: undefined };
  const mailed = () => ({ verifications: s.passwords.requestVerification.args.map(([id]) => id), notices: s.passwords.notifyAccountExists.args.map(([id]) => id) });

  beforeEach(() => start());
  afterEach(() => app?.dispose());

  it('a new address: 202 { status: accepted }, the account as given, one verification mail and a success in the audit', async () => {
    expect(answerOf(await post(BODY))).to.deep.eq(ACCEPTED);

    expect(s.register.callCount).to.eq(1);
    const [data, ctx] = s.register.firstCall.args as unknown as [object, AuthnContext];
    expect(data).to.deep.eq(BODY);
    expect(ctx).to.deep.include({ ip: IP, userAgent: 'mocha', purpose: 'request' });
    const id = (await s.identities.findByLogin(BODY.login))!;
    expect(mailed()).to.deep.eq({ verifications: [id], notices: [] });
    expect(s.events.all()).to.have.length(1);
    expect(s.events.all()[0]).to.deep.include({ type: 'identity.register', outcome: 'success', identity: id, ip: IP });
    expect(JSON.stringify(s.events.all())).to.not.contain(BODY.password);
  });

  it('a taken address: the same answer, one account-exists mail to its owner and a failure in the audit', async () => {
    const created = await post(BODY);
    s.events.clear();
    s.passwords.requestVerification.resetHistory();
    const exists = await post(TAKEN);

    expect(answerOf(exists)).to.deep.eq(answerOf(created));
    expect(Object.keys(exists.headers), 'no header tells them apart').to.have.members(Object.keys(created.headers));
    expect(mailed()).to.deep.eq({ verifications: [], notices: [s.owner] });
    expect(s.events.all()).to.have.length(1);
    expect(s.events.all()[0]).to.deep.include({ type: 'identity.register', outcome: 'failure', reason: 'exists', identity: s.owner });
  });

  describe('the mails: RegistrationMailHook, an after hook on authn.registration', () => {
    it('watches only authn.registration and defines only an after phase', () => {
      const hook = new RegistrationMailHook();
      expect([...hook.actions]).to.deep.eq(['authn.registration']);
      expect(hook.order).to.eq(0);
      expect(hook).to.not.have.property('before');
      expect(hook).to.not.have.property('failed');
    });

    it('without it the route mails nobody and answers the same 202 for a new and a taken address', async () => {
      await app.dispose();
      await start((c) => c.unregister(RegistrationMailHook));
      expect(answerOf(await post(BODY))).to.deep.eq(ACCEPTED);
      expect(answerOf(await post(TAKEN))).to.deep.eq(ACCEPTED);

      expect(mailed()).to.deep.eq({ verifications: [], notices: [] });
      expect(s.events.all().map((e) => e.outcome)).to.deep.eq(['success', 'failure']);
    });

    it('sends no account-exists mail with authn.http.registration.notifyExisting false', async () => {
      app.config.set('authn.http.registration.notifyExisting', false);
      expect(answerOf(await post(TAKEN))).to.deep.eq(ACCEPTED);
      expect(mailed()).to.deep.eq({ verifications: [], notices: [] });
    });

    it('takes one path for both outcomes: one mail each, for the outcome an application hook sees too, with the request context', async () => {
      await post(BODY);
      await post(TAKEN);

      const id = (await s.identities.findByLogin(BODY.login))!;
      expect(s.hook.calls.filter((c) => c.phase === 'after').map((c) => c.output)).to.deep.eq([
        { status: 'created', id },
        { status: 'exists', id: s.owner },
      ]);
      expect(mailed()).to.deep.eq({ verifications: [id], notices: [s.owner] });
      for (const [, ctx] of [...s.passwords.requestVerification.args, ...s.passwords.notifyAccountExists.args]) expect(ctx).to.deep.include({ ip: IP, userAgent: 'mocha', purpose: 'request' });
    });

    it('mails nobody for a registration a before hook refused', async () => {
      await app.dispose();
      await start((c) => bind(c, ActionHook, 'RefusingRegistrationHook', refusingHook('authn.registration', 'not-today')));
      const res = await post(BODY);

      expect(res.status).to.eq(400);
      expect(res.body).to.deep.include({ error: 'action_refused', code: 'not-today' });
      expect(s.register.callCount).to.eq(0);
      expect(mailed()).to.deep.eq({ verifications: [], notices: [] });
    });

    it('a mail that cannot be requested is logged by its class only, and the answer does not change', async () => {
      s.passwords.requestVerification.rejects(new Error('mail queue down'));
      s.passwords.notifyAccountExists.rejects(new Error('mail queue down'));
      expect(answerOf(await post(BODY))).to.deep.eq(ACCEPTED);
      expect(answerOf(await post(TAKEN))).to.deep.eq(ACCEPTED);

      const logged = (app.container.get(MemoryTarget)?.getRecords() ?? []).map((r) => r.Variables);
      expect(logged.map((v) => String(v.message)).filter((m) => m.startsWith('A registration mail'))).to.deep.eq(Array(2).fill('A registration mail could not be requested: Error'));
      expect(JSON.stringify(logged)).to.not.contain('mail queue down').and.not.contain(TAKEN.email);
    });
  });

  describe('an application hook', () => {
    const hook = new ScriptedActionHook();

    beforeEach(async () => {
      hook.reset();
      await app.dispose();
      await start((c) => bind(c, ActionHook, 'ScriptedRegistrationHook', hook));
    });

    // The route refuses an address with spaces before any hook runs, so the hook normalises the case instead.
    it('that normalises the email makes the password policy and the registrar see the normalised value', async () => {
      hook.mutate('authn.registration', (input) => ({ email: String(input.email).toLowerCase() }));
      expect((await post({ ...BODY, email: 'Newcomer@Example.TEST' })).status).to.eq(202);
      expect(s.register.args.map(([data]) => data)).to.deep.eq([BODY]);
      expect(s.passwords.check.lastCall.args).to.deep.eq([BODY.password, { login: BODY.login, email: BODY.email }]);
    });

    it('that writes the output id in place moves neither the mail nor the audit from the account the registrar made', async () => {
      hook.tamper('authn.registration', (output) => Object.assign(output.id as IdentityRef, { id: 'someone-else' }), 'after');
      expect((await post(BODY)).status).to.eq(202);

      const id = (await s.identities.findByLogin(BODY.login))!;
      expect(mailed()).to.deep.eq({ verifications: [id], notices: [] });
      expect(s.events.all().map((e) => e.identity)).to.deep.eq([id]);
      expect(hook.calls('authn.registration').at(-1)).to.deep.include({ phase: 'after', output: { status: 'created', id } });
      expect(hook.landed()).to.deep.eq([]);
    });
  });

  for (const [label, refusal] of [
    ['a refused authn.password.set inside the registrar', () => new ActionRefused('authn.password.set', 'not-today')],
    ['the InvalidArgument users makes of a refused set', () => new InvalidArgument('Password does not meet requirements', 'password')],
  ] as const) {
    it(`${label} answers the accepted 202 of a taken address, mails nobody, and the audit tells`, async () => {
      s.register.restore();
      sinon.stub(s.registrar, 'register').rejects(refusal());
      expect(answerOf(await post(BODY))).to.deep.eq(ACCEPTED);
      expect(mailed()).to.deep.eq({ verifications: [], notices: [] });
      expect(s.events.all().map((e) => [e.type, e.outcome])).to.deep.eq([['identity.register', 'failure']]);
    });
  }

  describe('the password policy', () => {
    it('is checked with the login and the email as context', async () => {
      await post(BODY);
      expect(s.passwords.check.args).to.deep.eq([[BODY.password, { login: BODY.login, email: BODY.email }]]);
    });

    it('answers 400 password_rejected with the violations and registers nothing, the same for a taken address', async () => {
      s.passwords.check.resolves(['too_short', 'similar_to_identifier']);
      const fresh = answerOf(await post({ ...BODY, password: 'short' }));
      expect(fresh.status).to.eq(400);
      expect(fresh.body).to.deep.include({ error: 'password_rejected', violations: ['too_short', 'similar_to_identifier'] });

      expect(answerOf(await post({ ...TAKEN, password: 'short' }))).to.deep.eq(fresh);
      expect(s.register.callCount).to.eq(0);
      expect(mailed()).to.deep.eq({ verifications: [], notices: [] });
    });

    it('answers 400 password_rejected too_long for a password past the hard cap, without asking the service', async () => {
      const res = await post({ ...BODY, password: 'x'.repeat(1025) });
      expect(res.status).to.eq(400);
      expect(res.body).to.deep.include({ error: 'password_rejected', violations: ['too_long'] });
      expect(s.passwords.check.callCount).to.eq(0);
    });

    it('answers 400 password_mismatch when confirmPassword differs', async () => {
      const res = await post({ ...BODY, confirmPassword: 'other' });
      expect(res.status).to.eq(400);
      expect(res.body).to.deep.include({ error: 'password_mismatch' });
    });
  });

  describe('the body', () => {
    it('answers 400 and asks nobody for a missing, blank, non-string or over-long login or email', async () => {
      const bad: unknown[] = ['[]', {}, { ...BODY, login: '' }, { ...BODY, login: 7 }, { ...BODY, login: 'x'.repeat(256) }, { ...BODY, email: '' }, { ...BODY, email: ['a@b.c'] }, { ...BODY, email: 'x'.repeat(255) }, { ...BODY, email: 'no-at-sign' }, { login: BODY.login, password: BODY.password }];
      for (const [i, body] of bad.entries()) {
        const res = answerOf(await post(body, `192.0.2.${100 + i}`));
        expect(res.status, JSON.stringify(body)).to.eq(400);
        expect(res.noStore, JSON.stringify(body)).to.eq(true);
      }
      for (const call of [{}, { headers: { 'Content-Type': 'application/xml' }, body: '<a/>' }]) {
        const res = await app.send('/auth/register', { method: 'POST', ...call });
        expect(answerOf(res), JSON.stringify(call)).to.deep.include({ status: 400, noStore: true });
        expect(res.body, JSON.stringify(call)).to.have.property('error', 'invalid_login');
      }
      // The JSON parser refuses these before the route, so its headers are missing.
      for (const body of ['null', '"x"']) expect((await post(body)).status, body).to.eq(400);
      expect(s.register.callCount).to.eq(0);
      expect(s.passwords.check.callCount).to.eq(0);
    });

    it('answers each field its own code, in the order the route checks them, and an unknown field 400 invalid_field', async () => {
      for (const [change, error] of [
        [{ login: 7, email: 'no-at-sign' }, 'invalid_login'],
        [{ email: 'no-at-sign', password: '' }, 'invalid_email'],
        [{ password: 42 }, 'invalid_password'],
        [{ confirmPassword: 42 }, 'password_mismatch'],
        [{ captcha: 'x' }, 'invalid_field'],
      ] as const) {
        expect((await post({ ...BODY, ...change })).body, error).to.have.property('error', error);
      }
      expect(s.register.callCount).to.eq(0);
    });

    it('answers 400 invalid_registration when the registrar refuses the input, naming the field and nothing else', async () => {
      s.register.restore();
      sinon.stub(s.registrar, 'register').rejects(new InvalidArgument('Login __system__ is reserved', 'login'));
      const res = await post(BODY);

      expect(res.status).to.eq(400);
      expect(res.body).to.deep.eq({ error: 'invalid_registration', message: 'the registration was refused', field: 'login' });
    });

    it('a failure of the registrar that is not about the input answers 500 and mails nobody', async () => {
      s.register.restore();
      sinon.stub(s.registrar, 'register').rejects(new Error('database down'));
      const res = await post(BODY);

      expect(res.status).to.eq(500);
      expect(mailed()).to.deep.eq({ verifications: [], notices: [] });
    });
  });

  describe('throttle', () => {
    it('counts each request in the register flow, keyed on the address and the client ip, an IPv6 client on its /64', async () => {
      await post(BODY);
      await post({ ...BODY, email: 'Other@Example.test' }, '2001:db8::1');
      await post({ ...BODY, email: 'third@example.test' }, '2001:db8::ffff');
      await post({ ...BODY, email: 'fourth@example.test' }, '2001:db8:0:1::1');

      expect(s.throttle.attempts.map(({ keys, flow }) => ({ keys, flow }))).to.deep.eq(
        [
          ['newcomer@example.test', IP],
          ['other@example.test', '2001:db8::/64'],
          ['third@example.test', '2001:db8::/64'],
          ['fourth@example.test', '2001:db8:0:1::/64'],
        ].map(([address, ip]) => ({ keys: [{ kind: 'account', value: `register:${address}` }, { kind: 'ip', value: ip }], flow: 'register' })),
      );
    });

    it('a refused attempt answers 429 with Retry-After and registers nothing; the next one is served', async () => {
      s.throttle.refuse(RETRY_AFTER);
      const refused = answerOf(await post(BODY));
      expect(refused).to.deep.include({ status: 429, noStore: true, retryAfter: String(RETRY_AFTER) });
      expect(refused.body).to.deep.include({ error: 'throttled' });
      expect(s.passwords.check.callCount).to.eq(0);
      expect(s.register.callCount).to.eq(0);

      expect((await post(BODY)).status).to.eq(202);
    });
  });
});
