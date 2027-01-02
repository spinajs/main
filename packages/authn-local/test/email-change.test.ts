import 'mocha';
import { expect } from 'chai';
import { IdentityAddressVerifier } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { MemorySecretStore } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';

import type { AuthnMailDelivery } from '../src/mail/contracts.js';
import { InlineAuthnMailDispatcher } from '../src/mail/inline.js';
import { LOGIN, PendingAddress, RecordingDispatcher, ctx, setup } from './mail/support.js';
import type { LocalAppOptions } from './support/local-app.js';

const VERIFY_URL = 'https://app.example.com/verify';
const NEW = 'new@example.com';
const OTHER = 'other@example.com';

class RecordingVerifier extends IdentityAddressVerifier {
  public readonly marked: IdentityRef[] = [];
  public async markVerified(id: IdentityRef): Promise<void> {
    this.marked.push(id);
  }
}

class CountingSecretStore extends MemorySecretStore {
  public redeems = 0;
  public async redeem(identity: IdentityRef, purpose: string, raw: string): Promise<boolean> {
    this.redeems++;
    return super.redeem(identity, purpose, raw);
  }
}

const recording = (deliver: AuthnMailDelivery) => new RecordingDispatcher(new InlineAuthnMailDispatcher(deliver, { warn: () => undefined }));

async function changing(address: string | null = NEW, over: LocalAppOptions = {}) {
  const change = new PendingAddress(address);
  const verifier = new RecordingVerifier();
  const secrets = new CountingSecretStore();
  const x = await setup({ addressChange: change, verifier, secrets, local: { verify: { url: VERIFY_URL } }, ...over }, recording);
  return { ...x, change, verifier, secrets };
}

type Parts = Awaited<ReturnType<typeof changing>>;

let ip = 1;
/** A client of its own: the redeems and requests of one test do not throttle each other by ip. */
const from = () => ctx({ ip: `203.0.113.${ip++ % 250}` });

const changeMails = (x: Parts) => x.mailer.mails.filter((m) => m.purpose === 'email-change');

async function mailed(x: Parts) {
  expect(await x.service.requestAddressChange(x.alice, from())).to.deep.equal({ status: 'accepted' });
  await x.service.drain();
  return changeMails(x).at(-1)!;
}

/** A second request of the same account, past the backoff. */
async function mailedAgain(x: Parts) {
  const before = changeMails(x).length;
  expect(await x.service.deliver({ identity: x.alice, purpose: 'email-change', ttlSeconds: 600, requestedAt: new Date() })).to.equal(true);
  return changeMails(x)[before];
}

const audited = (x: Parts, type: string) => x.events.all().filter((e) => e.type === type);

describe('LocalPasswordService email change', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  describe('requestAddressChange', () => {
    it('dispatches one request of purpose email-change that holds no secret and no address, and audits it', async () => {
      const x = await changing();
      await mailed(x);

      expect(x.dispatcher!.requests).to.have.length(1);
      const [request] = x.dispatcher!.requests;
      expect(request).to.include({ purpose: 'email-change', ttlSeconds: 86400 });
      expect(Object.keys(request).sort()).to.deep.equal(['identity', 'purpose', 'requestedAt', 'ttlSeconds']);
      expect(JSON.stringify(request)).to.not.contain(NEW);
      expect(audited(x, 'address.verify.request').map((e) => [e.outcome, e.identity, e.data])).to.deep.equal([['success', x.alice, { via: 'email-change' }]]);
    });

    it('mails the pending address, with the verify page and a secret whose purpose fits DbSecretStore', async () => {
      const x = await changing();
      const mail = await mailed(x);

      expect(mail).to.include({ purpose: 'email-change', url: VERIFY_URL, ttlSeconds: 86400 });
      expect(mail.to).to.deep.equal({ email: NEW, name: 'Alice' });
      const purposes = x.secrets.rows().map((r) => r.purpose);
      expect(purposes).to.have.length(1);
      expect(purposes[0]).to.match(/^email-change:/);
      expect(purposes[0].length).to.be.at.most(32);
    });

    it('mails nothing with nothing pending or for a banned identity, with the same answer', async () => {
      const none = await changing(null);
      expect(await none.service.requestAddressChange(none.alice, from())).to.deep.equal({ status: 'accepted' });
      const banned = await changing();
      banned.identities.setStatus(banned.alice, { banned: true });
      expect(await banned.service.requestAddressChange(banned.alice, from())).to.deep.equal({ status: 'accepted' });

      for (const [x, reason] of [
        [none, 'no_pending'],
        [banned, 'status'],
      ] as const) {
        await x.service.drain();
        expect(x.dispatcher!.requests, reason).to.have.length(0);
        expect(audited(x, 'address.verify.request').map((e) => [e.outcome, e.reason])).to.deep.equal([['failure', reason]]);
      }
    });

    it('mails the address pending at delivery, and nothing when the change was cancelled', async () => {
      const x = await changing();
      const request = { identity: x.alice, purpose: 'email-change', ttlSeconds: 600, requestedAt: new Date() } as const;
      x.change.address = OTHER;
      expect(await x.service.deliver(request)).to.equal(true);
      expect(changeMails(x).map((m) => m.to.email)).to.deep.equal([OTHER]);

      x.change.address = null;
      expect(await x.service.deliver(request)).to.equal(false);
      expect(changeMails(x)).to.have.length(1);
    });

    it('drops the mail when the pending address changes while its secret is issued', async () => {
      const x = await changing();
      const issue = x.secrets.issue.bind(x.secrets);
      x.secrets.issue = async (...args) => {
        const raw = await issue(...args);
        x.change.address = OTHER;
        return raw;
      };
      expect(await x.service.deliver({ identity: x.alice, purpose: 'email-change', ttlSeconds: 600, requestedAt: new Date() })).to.equal(false);
      expect(changeMails(x)).to.have.length(0);
      expect(x.secrets.rows().every((r) => r.usedAt !== null)).to.equal(true);
    });

    it('is throttled on its own account key, also with nothing pending, and leaves the verify request alone', async () => {
      for (const address of [NEW, null]) {
        const x = await changing(address);
        x.identities.setStatus(x.alice, { addressVerified: false });
        expect((await x.service.requestAddressChange(x.alice, from())).status).to.equal('accepted');
        expect((await x.service.requestAddressChange(x.alice, from())).status, String(address)).to.equal('throttled');
        expect(audited(x, 'throttle.block').map((e) => e.data)).to.deep.equal([{ flow: 'email-change' }]);
        expect((await x.service.requestVerification(x.alice, from())).status).to.equal('accepted');
      }
    });
  });

  describe('redeemVerification', () => {
    it('confirms the pending address and marks nothing through the IdentityAddressVerifier', async () => {
      const x = await changing();
      const mail = await mailed(x);
      const now = new Date('2026-12-16T12:00:00Z');

      expect(await x.service.redeemVerification(mail.secret, ctx({ now }))).to.deep.equal({ status: 'verified' });
      expect(x.change.confirmed).to.deep.equal([{ id: x.alice, address: NEW, at: now }]);
      expect(x.verifier.marked).to.have.length(0);
      expect(audited(x, 'address.verify').map((e) => [e.outcome, e.identity, e.data])).to.deep.equal([['success', x.alice, { via: 'email-change' }]]);
    });

    it('refuses a secret mailed for another pending address, without asking the store', async () => {
      const x = await changing();
      const mail = await mailed(x);
      x.change.address = OTHER;
      expect(await x.service.redeemVerification(mail.secret, from())).to.deep.equal({ status: 'invalid' });
      expect(x.change.confirmed).to.have.length(0);
    });

    it('answers invalid when the store refuses the change', async () => {
      const x = await changing();
      const mail = await mailed(x);
      x.change.refuse = true;
      expect(await x.service.redeemVerification(mail.secret, from())).to.deep.equal({ status: 'invalid' });
      expect(audited(x, 'address.verify').map((e) => [e.outcome, e.reason, e.data])).to.deep.equal([['failure', 'change_refused', { via: 'email-change' }]]);
    });

    it('takes a secret once', async () => {
      const x = await changing();
      const mail = await mailed(x);
      expect(await x.service.redeemVerification(mail.secret, from())).to.deep.equal({ status: 'verified' });
      expect(await x.service.redeemVerification(mail.secret, from())).to.deep.equal({ status: 'invalid' });
      expect(x.change.confirmed).to.have.length(1);
    });

    it('keeps the kinds apart: a verify secret verifies the current address, a change secret resets no password', async () => {
      const x = await changing();
      x.identities.setStatus(x.alice, { addressVerified: false });
      await x.service.requestVerification(x.alice, from());
      const change = await mailed(x);
      const verify = x.mailer.mails.find((m) => m.purpose === 'verify')!;

      expect(await x.service.redeemVerification(verify.secret, from())).to.deep.equal({ status: 'verified' });
      expect(x.verifier.marked).to.deep.equal([x.alice]);
      expect(x.change.confirmed).to.have.length(0);
      for (const secret of [change.secret, change.secret.split('.')[1]]) {
        expect(await x.service.redeemReset(LOGIN, secret, 'New-Password-2', from())).to.deep.equal({ status: 'invalid' });
      }
    });

    it('after a change to another address and back, only the last mail for the first one confirms', async () => {
      const x = await changing();
      const first = await mailed(x);
      x.change.address = OTHER;
      await mailedAgain(x);
      x.change.address = NEW;
      const last = await mailedAgain(x);

      expect(await x.service.redeemVerification(first.secret, from())).to.deep.equal({ status: 'invalid' });
      expect(await x.service.redeemVerification(last.secret, from())).to.deep.equal({ status: 'verified' });
    });

    it('redeems exactly twice for every kind of secret, so the time does not tell them apart', async () => {
      const x = await changing();
      x.identities.setStatus(x.alice, { addressVerified: false });
      const bob = x.identities.add({ login: 'bob', email: 'bob@example.com', status: { banned: true } });
      await x.service.requestVerification(x.alice, from());
      const change = await mailed(x);
      const verify = x.mailer.mails.find((m) => m.purpose === 'verify')!;
      const of = (id: IdentityRef) => `${Buffer.from(JSON.stringify([id.type, id.id])).toString('base64url')}.${'b'.repeat(43)}`;

      for (const [kind, secret, status] of [
        ['too long', 'x'.repeat(5000), 'invalid'],
        ['malformed', 'not-a-secret', 'invalid'],
        ['unknown identity', of({ type: 'user', id: 'nobody' }), 'invalid'],
        ['banned identity', of(bob), 'invalid'],
        ['wrong secret', of(x.alice), 'invalid'],
        ['verify', verify.secret, 'verified'],
        ['email change', change.secret, 'verified'],
      ] as const) {
        x.secrets.redeems = 0;
        expect((await x.service.redeemVerification(secret, from())).status, kind).to.equal(status);
        expect(x.secrets.redeems, kind).to.equal(2);
      }
    });

    it('confirms a change without an IdentityAddressVerifier, and throws with neither', async () => {
      const x = await changing(NEW, { verifier: null });
      const mail = await mailed(x);
      expect(await x.service.redeemVerification(mail.secret, from())).to.deep.equal({ status: 'verified' });

      const neither = await changing(NEW, { verifier: null, addressChange: null });
      const failed = await neither.service.redeemVerification(mail.secret, from()).catch((e: Error) => e);
      expect(failed).to.be.instanceOf(Error).with.property('message', 'Address verification needs an IdentityAddressVerifier, and none is registered');
      const asked = await neither.service.requestAddressChange(neither.alice, from()).catch((e: Error) => e);
      expect(asked).to.be.instanceOf(Error).with.property('message', 'An email change needs an IdentityAddressChange, and none is registered');
    });
  });
});
