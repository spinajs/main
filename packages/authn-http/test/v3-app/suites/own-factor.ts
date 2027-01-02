import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { MfaEnrolmentMarks } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeClock, totpFromProvisioning } from '@spinajs/authn-testing';
import type { ConfigOverrides, HttpResponse } from '@spinajs/authn-testing';
import { isNonEmptyString } from '@spinajs/util';

import { expectFailureBody, expectRefused } from '../answers.js';
import { read } from '../app.js';
import { ROUTES } from '../behaviour/harness.js';
import { MFA_STEPS, n8bHarness } from '../behaviour/n8b-harness.js';
import type { LaneHarness } from '../behaviour/n8b-harness.js';
import { MfaClient, later } from './mfa-enrolment.js';

const STEP = 'email-code';
/** Past the wait between two code requests for one login. */
const NEXT_REQUEST = 61;

let users = 0;

/** The mailed code as the login and as the second factor, over the real EmailCodeStrategy, EmailCodeMfaStep and TotpMfaStep. */
export function ownFactorSuite(): void {
  let h: LaneHarness;

  const open = async (config: ConfigOverrides = {}) => {
    h = await n8bHarness({ rule: 'A36', facet: 'A36/local', caseName: 'own factor', clock: new FakeClock(), config }, { 'authn.mfa.steps': [...MFA_STEPS, { name: STEP, service: 'EmailCodeMfaStep' }] });
  };

  afterEach(async () => {
    await h?.dispose?.();
  });

  const user = async (...steps: ('totp' | typeof STEP)[]) => {
    users++;
    const u = { login: `own-factor-${users}@example.test`, password: `Own-Factor-Pass-${users}` };
    const ref = await h.seed!.user(u);
    if (steps.includes('totp')) await h.mfa!.enrol(ref);
    if (steps.includes(STEP)) expect(await (await DI.resolve(MfaEnrolmentMarks)).mark(ref, STEP)).to.eq(true);
    return { ...u, ref };
  };

  const post = (c: MfaClient, path: string, body: Record<string, unknown>) => c.send({ method: 'POST', path, body });
  const gated = (c: MfaClient) => c.send({ method: 'GET', path: '/v3-app-mfa-gated/fresh' });
  const mails = (id: IdentityRef) => h.outbox!.sent(id, 'code');

  /** The code a login request mails; anybody may ask for one, also while a session is open. */
  const requested = async (u: { login: string; ref: IdentityRef }): Promise<string> => {
    const before = await mails(u.ref);
    expect((await post(new MfaClient(), '/auth/code/request', { login: u.login })).status).to.eq(202);
    expect(await mails(u.ref)).to.eq(before + 1);
    return (await h.outbox!.secretFor(u.ref, 'code'))!;
  };

  const codeLogin = async (u: { login: string; ref: IdentityRef }): Promise<{ c: MfaClient; res: HttpResponse }> => {
    const c = new MfaClient();
    const res = await post(c, '/auth/code/login', { login: u.login, code: await requested(u) });
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    return { c, res };
  };

  /** The mailed code of the challenge route. */
  const challenged = async (c: MfaClient, id: IdentityRef): Promise<string> => {
    const before = await mails(id);
    expect((await post(c, '/auth/mfa/challenge', { step: STEP })).status).to.eq(202);
    expect(await mails(id), 'the challenge mails a code').to.eq(before + 1);
    return (await h.outbox!.secretFor(id, 'code'))!;
  };

  describe('an active session', () => {
    beforeEach(() => open());

    it('of a code login is not stepped up by a second mailed code, and the challenge route mails none', async () => {
      const u = await user(STEP);
      const { c } = await codeLogin(u);
      const before = await mails(u.ref);
      expect((await post(c, '/auth/mfa/challenge', { step: STEP })).status).to.eq(202);
      expect(await mails(u.ref)).to.eq(before);

      await later(NEXT_REQUEST, async () => {
        const code = await requested(u);
        expectFailureBody(await post(c, '/auth/mfa/step-up', { step: STEP, code }));
        expectFailureBody(await post(c, '/auth/mfa/step-up', { code }));
        expectRefused(await gated(c), 403, 'fresh_mfa_required');
      });
    });

    it('of a code login steps up with TOTP, the step taken when the body names none', async () => {
      const u = await user('totp', STEP);
      const { c } = await codeLogin(u);
      expect((await post(c, '/auth/mfa/step-up', { code: await h.mfa!.code(u.ref) })).status).to.eq(200);
      expect((await gated(c)).status).to.eq(200);
    });

    it('of a code login gets new recovery codes only after another factor', async () => {
      const u = await user('totp', STEP);
      const { c } = await codeLogin(u);
      expectRefused(await c.recoveryCodes(), 403, 'fresh_mfa_required');
      expect((await c.stepUp(await h.mfa!.code(u.ref))).status).to.eq(200);
      expect((await c.recoveryCodes()).status).to.eq(200);
    });

    it('of a code login steps up with a recovery code', async () => {
      const u = await user('totp', STEP);
      const { c } = await codeLogin(u);
      const [code] = await h.mfa!.recoveryCodes!(u.ref);
      expect((await post(c, '/auth/mfa/step-up', { step: 'recovery', code })).status).to.eq(200);
      expect((await gated(c)).status).to.eq(200);
    });

    it('of a password login steps up with a mailed code', async () => {
      const u = await user();
      const c = new MfaClient();
      expect((await c.send(ROUTES.login!(u.login, u.password))).status).to.eq(200);
      await (await DI.resolve(MfaEnrolmentMarks)).mark(u.ref, STEP);
      expect((await post(c, '/auth/mfa/step-up', { step: STEP, code: await challenged(c, u.ref) })).status).to.eq(200);
      expect((await gated(c)).status).to.eq(200);
    });

    it('enrolled in another step since the TOTP enrolment began confirms it after a recent second factor', async () => {
      const u = await user();
      const c = new MfaClient();
      expect((await c.send(ROUTES.login!(u.login, u.password))).status).to.eq(200);
      const provisioning = read((await c.begin()).body, isNonEmptyString, 'provisioning');
      await (await DI.resolve(MfaEnrolmentMarks)).mark(u.ref, STEP);
      const stepUp = async () => expect((await c.stepUp(await challenged(c, u.ref), STEP)).status).to.eq(200);
      const refused = async () => {
        for (const code of [totpFromProvisioning(provisioning, new Date()), '000000']) expectRefused(await c.confirm(code), 403, 'fresh_mfa_required');
        expect(h.recorded.filter((e) => e.type === 'mfa.enrol'), 'no code was checked').to.deep.eq([]);
      };

      await refused();
      await stepUp();
      await later(301, async () => {
        await refused();
        await stepUp();
        const confirmed = await c.confirm(totpFromProvisioning(provisioning, new Date()));
        expect(confirmed.status, JSON.stringify(confirmed.body)).to.eq(200);
        expect(confirmed.body).to.have.property('recoveryCodes').that.has.length(10);
      });
    });
  });

  describe('a pending session, with email-code in authn.mfa.policy.methods', () => {
    beforeEach(() => open({ authn: { mfa: { policy: { methods: ['password', STEP] } } } }));

    it('of a code login is told no step it could pass, and a second mailed code does not complete it', async () => {
      const u = await user(STEP);
      const { c, res } = await codeLogin(u);
      expect(res.body).to.deep.eq({ MfaRequired: [], MfaEnrol: [] });
      expect((await c.send(ROUTES.whoami!())).body).to.deep.eq(res.body);
      const before = await mails(u.ref);
      expect((await post(c, '/auth/mfa/challenge', { step: STEP })).status).to.eq(202);
      expect(await mails(u.ref)).to.eq(before);
      await later(NEXT_REQUEST, async () => expectFailureBody(await post(c, '/auth/mfa/verify', { step: STEP, code: await requested(u) })));
    });

    it('of a code login completes with TOTP, the one step it is told', async () => {
      const u = await user('totp', STEP);
      const { c, res } = await codeLogin(u);
      expect(res.body).to.deep.eq({ MfaRequired: ['totp'], MfaEnrol: [] });
      expect((await post(c, '/auth/mfa/verify', { code: await h.mfa!.code(u.ref) })).status).to.eq(200);
      expect((await gated(c)).status).to.eq(200);
    });

    it('of a password login completes with a mailed code', async () => {
      const u = await user(STEP);
      const c = new MfaClient();
      expect((await c.send(ROUTES.login!(u.login, u.password))).body).to.deep.eq({ MfaRequired: [STEP], MfaEnrol: [] });
      expect((await post(c, '/auth/mfa/verify', { code: await challenged(c, u.ref) })).status).to.eq(200);
      expect((await gated(c)).status).to.eq(200);
    });
  });
}
