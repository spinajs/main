import 'mocha';
import { expect } from 'chai';
import type { AuthnContext, IdentityRef } from '@spinajs/authn/contracts';
import { FakeClock } from '@spinajs/authn-testing';

import { EMAIL_CODE_STEP } from '../src/email-code/step.js';
import { LOGIN } from './mail/support.js';
import { startLogin } from './support/login-app.js';

const PASSWORD = 'Correct-Horse-9';

describe('the local password service behind AuthnService', function () {
  this.timeout(60_000);

  const clock = new FakeClock();
  let app: Awaited<ReturnType<typeof startLogin>>;
  let alice: IdentityRef;

  const start = async (authn?: Parameters<typeof startLogin>[0]) => {
    app = await startLogin(authn);
    alice = await app.seed.user({ login: LOGIN, password: PASSWORD });
  };

  const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => ({ now: clock.now(), purpose: 'login', ip: '198.51.100.4', ...over });
  const logIn = () => app.service.authenticate({ kind: 'password', login: LOGIN, password: PASSWORD }, ctx());

  beforeEach(() => clock.install());
  afterEach(async () => {
    clock.uninstall();
    await app.dispose();
  });

  it('a login refused for an unverified address gets in after the mailed secret is redeemed', async () => {
    await start({ login: { requireVerifiedAddress: true } });
    app.identities.setStatus(alice, { addressVerified: false });
    expect(await logIn()).to.include({ status: 'failure', reason: 'unverified_address' });

    await app.password.requestVerification(alice, ctx({ purpose: 'request' }));
    await app.password.drain();
    expect(await app.password.redeemVerification(app.mailer.mails[0].secret, ctx({ purpose: 'request' }))).to.deep.equal({ status: 'verified' });
    expect((await logIn()).status).to.equal('success');
  });

  it('a step-up every five minutes gets its mail each time: a right code clears the count of requested codes', async () => {
    await start();
    const login = await logIn();
    if (login.status !== 'success' || !login.session) throw new Error(`the login answered ${login.status}`);
    app.identities.setStatus(alice, { addressVerified: true });
    await app.marks.mark(alice, EMAIL_CODE_STEP);

    let session = login.session;
    for (let i = 1; i <= 6; i++) {
      await app.step.challenge(alice, ctx({ session }));
      await app.password.drain();
      expect(app.mailer.mails, `mail ${i}`).to.have.length(i);
      const done = await app.service.stepUp(session, EMAIL_CODE_STEP, app.mailer.mails[i - 1].secret, ctx({ session }));
      if (done.status !== 'success' || !done.session) throw new Error(`step-up ${i} answered ${done.status}`);
      session = done.session;
      clock.advance(300_000);
    }
  });
});
