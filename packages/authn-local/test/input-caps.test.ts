import 'mocha';
import { expect } from 'chai';
import { IdentityAddressVerifier, PASSWORD_HARD_CAP } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemoryPasswordCredentialStore, RecordingThrottle } from '@spinajs/authn-testing';

import { EmailCodes } from '../src/email-code/codes.js';
import { EmailCodeStrategy } from '../src/email-code/strategy.js';
import { Argon2PasswordHasher } from '../src/hasher.js';
import type { AuthnMailDelivery } from '../src/mail/contracts.js';
import { InlineAuthnMailDispatcher } from '../src/mail/inline.js';
import { LocalPasswordStrategy } from '../src/strategy.js';
import { RecordingDispatcher, ctx, setup } from './mail/support.js';

const LONG_LOGIN = `${'a'.repeat(PASSWORD_HARD_CAP - 7)}@ex.com`.padEnd(PASSWORD_HARD_CAP + 1, 'm');
const LONGEST_LOGIN = LONG_LOGIN.slice(0, PASSWORD_HARD_CAP);
const PASSWORD = 'Correct-Horse-9';
const INVALID = { ok: false, reason: 'invalid_credentials' };

class NoopVerifier extends IdentityAddressVerifier {
  public async markVerified(): Promise<void> {
    return undefined;
  }
}

const recording = (deliver: AuthnMailDelivery) => new RecordingDispatcher(new InlineAuthnMailDispatcher(deliver, { warn: () => undefined }));

describe('authn-local input caps (VAL V9)', function () {
  this.timeout(60_000);

  it(`the login is longer than ${PASSWORD_HARD_CAP} characters`, () => {
    expect(LONG_LOGIN).to.have.length(PASSWORD_HARD_CAP + 1);
  });

  describe('LocalPasswordService', () => {
    async function withLongLogin() {
      const x = await setup({}, recording);
      const long = x.identities.add({ login: LONG_LOGIN, email: 'long@example.com' });
      x.identities.setStatus(long, { addressVerified: true });
      return { ...x, long };
    }

    it('requestReset accepts a login longer than the cap and mails nothing', async () => {
      const x = await withLongLogin();
      expect(await x.service.requestReset(LONG_LOGIN, ctx())).to.deep.equal({ status: 'accepted' });
      await x.service.drain();
      expect(x.mailer.mails).to.deep.equal([]);
    });

    it('requestCode accepts a login longer than the cap and mails nothing', async () => {
      const x = await withLongLogin();
      expect(await x.service.requestCode(LONG_LOGIN, ctx())).to.deep.equal({ status: 'accepted' });
      await x.service.drain();
      expect(x.mailer.mails).to.deep.equal([]);
    });

    for (const method of ['requestReset', 'requestCode'] as const) {
      it(`${method} mails to a login of ${PASSWORD_HARD_CAP} characters`, async () => {
        const x = await setup({}, recording);
        const longest = x.identities.add({ login: LONGEST_LOGIN, email: 'longest@example.com' });
        x.identities.setStatus(longest, { addressVerified: true });
        await x.passwords.set(longest, await x.hasher.hash(PASSWORD));
        expect(await x.service[method](LONGEST_LOGIN, ctx())).to.deep.equal({ status: 'accepted' });
        await x.service.drain();
        expect(x.mailer.mails).to.have.length(1);
      });

      it(`${method} accepts an empty login and one that is no string, counts nothing and audits nothing`, async () => {
        const throttle = new RecordingThrottle();
        const x = await setup({ throttle }, recording);
        for (const login of ['', undefined, 42]) expect(await x.service[method](login as string, ctx()), String(login)).to.deep.equal({ status: 'accepted' });
        await x.service.drain();
        expect(throttle.attempts).to.deep.equal([]);
        expect(x.events.all()).to.deep.equal([]);
      });
    }

    it('redeemVerification audits an empty secret and one that is no string as malformed, and looks one of the longest size up', async () => {
      const x = await setup({ throttle: new RecordingThrottle(), verifier: new NoopVerifier(), verifyUrl: 'https://app.example.com/verify' }, recording);
      const idPart = Buffer.from(JSON.stringify([x.alice.type, x.alice.id])).toString('base64url');
      const longest = `${idPart}.`.padEnd(PASSWORD_HARD_CAP, 's');

      for (const secret of ['', undefined, 42, longest]) expect(await x.service.redeemVerification(secret as string, ctx()), String(secret)).to.deep.equal({ status: 'invalid' });
      const verify = x.events.all().filter((e) => e.type === 'address.verify');
      expect(verify.map((e) => e.reason)).to.deep.equal(['malformed', 'malformed', 'malformed', 'secret']);
    });

    it('redeemVerification answers invalid for a well-formed secret longer than the cap, audited as malformed', async () => {
      const x = await setup({ verifier: new NoopVerifier(), verifyUrl: 'https://app.example.com/verify' }, recording);
      const idPart = Buffer.from(JSON.stringify([x.alice.type, x.alice.id])).toString('base64url');
      const secret = `${idPart}.${'s'.repeat(PASSWORD_HARD_CAP)}`;

      expect(await x.service.redeemVerification(secret, ctx())).to.deep.equal({ status: 'invalid' });
      const verify = x.events.all().filter((e) => e.type === 'address.verify');
      expect(verify.map((e) => `${e.outcome}:${e.reason}`)).to.deep.equal(['failure:malformed']);
    });
  });

  describe('LocalPasswordStrategy', () => {
    it('refuses a login longer than the cap even when it names an account', async () => {
      const identities = new FakeIdentityStore();
      const passwords = new MemoryPasswordCredentialStore();
      const hasher = new Argon2PasswordHasher({});
      const strategy = new LocalPasswordStrategy({ identities, passwords, hasher });
      await strategy.resolve();
      const long = identities.add({ login: LONG_LOGIN });
      await passwords.set(long, await hasher.hash(PASSWORD));
      const longest = identities.add({ login: LONGEST_LOGIN });
      await passwords.set(longest, await hasher.hash(PASSWORD));

      expect(await strategy.verify({ kind: 'password', login: LONG_LOGIN, password: PASSWORD }, ctx())).to.deep.equal(INVALID);
      expect(await strategy.verify({ kind: 'password', login: LONGEST_LOGIN, password: PASSWORD }, ctx())).to.deep.equal({ ok: true, identity: longest, method: 'password' });
      for (const login of ['', 42]) expect(await strategy.verify({ kind: 'password', login: login as string, password: PASSWORD }, ctx()), String(login)).to.deep.equal(INVALID);
    });
  });

  describe('EmailCodeStrategy', () => {
    it('refuses a login longer than the cap even with its code', async () => {
      const x = await setup({}, recording);
      const long = x.identities.add({ login: LONG_LOGIN, email: 'long@example.com' });
      x.identities.setStatus(long, { addressVerified: true });
      const code = await new EmailCodes(x.secrets).issue(long, 600);
      const strategy = new EmailCodeStrategy({ identities: x.identities, secrets: x.secrets });

      expect(await strategy.verify({ kind: 'email-code', login: LONG_LOGIN, code }, ctx())).to.deep.equal(INVALID);
      for (const login of ['', 42, LONG_LOGIN]) expect(strategy.throttleKeys({ kind: 'email-code', login, code }, ctx()), String(login)).to.deep.equal([]);
      expect(strategy.throttleKeys({ kind: 'email-code', login: LONGEST_LOGIN, code }, ctx())).to.deep.equal([{ kind: 'account', value: `code:${LONGEST_LOGIN}` }]);
    });
  });
});
