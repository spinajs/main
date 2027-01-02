import 'mocha';
import { expect } from 'chai';
import { disposeTestApps } from '@spinajs/testing';
import type { AuthnMailPurpose } from '../../src/mail/contracts.js';
import { EMAIL_CODE_PURPOSE } from '../../src/email-code/codes.js';
import { LOGIN, setup } from '../support/setup.js';

const NEW = 'moved@example.com';

/** Runs `then` right after the first secret of `purpose` was issued: the moment between the address lookup and the mail. */
async function movedDuringIssue(purpose: string, then: (x: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const x = await setup();
  const issue = x.secrets.issue.bind(x.secrets);
  const issued: string[] = [];
  let address = LOGIN;
  x.identities.display = async () => ({ email: address, name: 'Alice' });
  x.secrets.issue = async (...args) => {
    const raw = await issue(...args);
    if (args[1] === purpose && issued.push(raw) === 1) {
      address = NEW;
      await then(x);
    }
    return raw;
  };
  return { ...x, issued };
}

describe('AuthnMailDelivery.deliver: the address changes while the secret is issued', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  const deliver = (x: Awaited<ReturnType<typeof setup>>, purpose: AuthnMailPurpose) => x.delivery.deliver({ identity: x.alice, purpose, ttlSeconds: 600, requestedAt: new Date() });

  for (const [purpose, stored] of [
    ['reset', 'reset'],
    ['invite', 'invite'],
    ['verify', 'verify'],
    ['code', EMAIL_CODE_PURPOSE],
  ] as const) {
    it(`drops the ${purpose} mail of the old address, spends its secret and logs no address`, async () => {
      const x = await movedDuringIssue(stored, async () => undefined);

      expect(await deliver(x, purpose)).to.equal(false);

      expect(x.mailer.mails).to.have.length(0);
      expect(await x.secrets.redeem(x.alice, stored, x.issued[0])).to.equal(false);
      expect(x.warnings.join('\n')).to.contain('address changed').and.to.not.contain(LOGIN).and.to.not.contain(NEW);
    });
  }

  it('leaves a newer secret alone, the one mailed to the new address', async () => {
    const x = await movedDuringIssue('verify', async (y) => {
      expect(await deliver(y, 'verify')).to.equal(true);
    });

    expect(await deliver(x, 'verify')).to.equal(false);

    expect(x.mailer.mails.map((m) => m.to.email)).to.deep.equal([NEW]);
    expect(await x.secrets.redeem(x.alice, 'verify', x.issued[1])).to.equal(true);
  });
});
