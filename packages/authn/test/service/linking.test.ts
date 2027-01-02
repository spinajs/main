import assert from 'node:assert/strict';
import 'mocha';
import { ALICE, FakeStrategy } from '@spinajs/authn-testing';
import sinon from 'sinon';

import type { Credentials, ExternalSubject } from '../../src/index.js';
import { ctx, failure, failuresOf, listed, login, reasonsOf, seed, success, useCoreApp } from '../support/core-app.js';
import type { CoreApp } from '../support/core-app.js';

const PROVIDER = 'kit-idp';
const subject = (over: Partial<ExternalSubject> = {}): ExternalSubject => ({ provider: PROVIDER, subject: 'sub-1', email: ALICE.login, emailVerified: true, ...over });
const external = { kind: 'external', provider: PROVIDER, payload: { subject: 'sub-1' } } as Credentials;
const NEW_EMAIL = subject({ email: 'new@example.test' });

type Linking = { jit: boolean; byVerifiedEmail: boolean };

const signIn = (p: CoreApp) => p.service.authenticate(external, ctx());

describe('DefaultAuthnService: the identity of an external subject', function () {
  this.timeout(30000);

  const start = useCoreApp();

  async function boot(linking: Partial<Linking>, sub = subject()): Promise<CoreApp> {
    const p = await start({}, { authn: { linking } });
    p.externalSubjects.set(sub.subject, sub);
    return p;
  }

  it('logs a linked subject in as its identity', async () => {
    const p = await boot({});
    const a = await seed(p);
    await p.links.link(a, subject());
    assert.deepStrictEqual(success(await signIn(p)).identity, a);
  });

  it('answers not_linked without a link store', async () => {
    const p = await start({ omit: ['IdentityLinkStore'] }, { authn: { linking: { jit: true } } });
    p.externalSubjects.set('sub-1', subject());
    failure(await signIn(p), 'not_linked');
  });

  describe('by verified email', () => {
    it('links when authn.linking.byVerifiedEmail is on, and audits the link', async () => {
      const p = await boot({ byVerifiedEmail: true });
      const a = await seed(p);
      assert.deepStrictEqual(success(await signIn(p)).identity, a);
      assert.strictEqual(p.links.links.length, 1);
      assert.ok(p.events.ofType('identity.link').some((e) => e.outcome === 'success'));
    });

    it('matches the stored email without regard to case', async () => {
      const p = await boot({ byVerifiedEmail: true });
      const a = p.identities.add({ login: 'alice', email: 'Alice@Example.test' });
      assert.deepStrictEqual(success(await signIn(p)).identity, a);
      assert.strictEqual(p.links.links.length, 1);
    });

    for (const [label, linking, sub, identity] of [
      ['the switch is off', {}, subject(), { login: ALICE.login, email: ALICE.login }],
      ['the provider has not verified the email', { byVerifiedEmail: true }, subject({ emailVerified: false }), { login: ALICE.login, email: ALICE.login }],
      ['only a login name matches (I1)', { byVerifiedEmail: true }, subject({ email: 'boss@corp.test' }), { login: 'boss@corp.test', email: 'real-boss@other.test' }],
      ['the Kelvin sign stands for a k: only ASCII letters are folded', { byVerifiedEmail: true }, subject({ email: '\u212Aim@corp.test' }), { login: 'kim', email: 'kim@corp.test' }],
      ['the identity has no stored email', { byVerifiedEmail: true }, subject(), { login: ALICE.login }],
    ] as const) {
      it(`does not link when ${label}`, async () => {
        const p = await boot(linking, sub);
        p.identities.add(identity);
        failure(await signIn(p), 'not_linked');
        assert.strictEqual(p.links.links.length, 0);
        assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
      });
    }

    it('fails closed when the stored email cannot be read', async () => {
      const p = await boot({ byVerifiedEmail: true });
      await seed(p);
      sinon.stub(p.identities, 'display').rejects(new RangeError('store down'));
      failure(await signIn(p), 'invalid_credentials');
      assert.strictEqual(p.links.links.length, 0);
      assert.deepStrictEqual(
        failuresOf(p, 'login').map((e) => [e.reason, e.data]),
        [['store_error', { error: 'RangeError' }]],
      );
    });

    it('creates no link for an identity whose status refuses the login', async () => {
      const p = await boot({ byVerifiedEmail: true });
      await seed(p, ALICE, { banned: true });
      failure(await signIn(p), 'invalid_credentials');
      assert.strictEqual(p.links.links.length, 0);
    });
  });

  describe('just in time', () => {
    it('provisions an unlinked subject when authn.linking.jit is on', async () => {
      const p = await boot({ jit: true }, NEW_EMAIL);
      const r = success(await signIn(p));
      assert.strictEqual(p.identities.calls.provision.length, 1);
      assert.deepStrictEqual(p.links.links[0].identity, r.identity);
    });

    it('reads authn.linking when it decides, not at boot', async () => {
      const p = await boot({ jit: true }, NEW_EMAIL);
      p.configuration.set('authn.linking.jit', false);
      failure(await signIn(p), 'not_linked');
      p.configuration.set('authn.linking.jit', true);
      success(await signIn(p));
    });

    it('links a just provisioned identity even when its status refuses, so a retry does not provision again', async () => {
      const p = await boot({ jit: true }, NEW_EMAIL);
      const provision = sinon.stub(p.identities, 'provision').callsFake(async (ext: ExternalSubject) => p.identities.add({ login: ext.subject, email: ext.email, status: { active: false } }));
      failure(await signIn(p), 'invalid_credentials');
      failure(await signIn(p), 'invalid_credentials');
      assert.strictEqual(provision.callCount, 1);
      assert.strictEqual(p.links.links.length, 1);
      assert.deepStrictEqual(reasonsOf(p, 'login'), ['inactive', 'inactive']);
    });
  });

  describe("the provider's own switches (K6)", () => {
    /** Both switches of `authn.linking` on, and the kit external strategy with `linkingFor` replaced by `own`; undefined: no such method. */
    async function bootOwn(own: (() => Linking) | undefined) {
      const s = FakeStrategy.external({ provider: PROVIDER, subjects: new Map([['sub-1', subject()]]) });
      const linkingFor = own && sinon.fake(own);
      Object.defineProperty(s, 'linkingFor', { value: linkingFor });
      const p = await start({ strategies: listed(s) }, { authn: { linking: { jit: true, byVerifiedEmail: true } } });
      return { p, a: await seed(p), linkingFor };
    }

    for (const [label, own] of [
      ['has no linkingFor', undefined],
      ['switches both off', () => ({ jit: false, byVerifiedEmail: false })],
      [
        'throws in linkingFor',
        () => {
          throw new Error('boom');
        },
      ],
      ['answers non-booleans', () => ({ jit: 'yes', byVerifiedEmail: 1 }) as unknown as Linking],
      ['answers null', () => null as unknown as Linking],
    ] as const) {
      it(`neither provisions nor links by email for a strategy that ${label}, whatever authn.linking says`, async () => {
        const { p, linkingFor } = await bootOwn(own);
        failure(await signIn(p), 'not_linked');
        assert.strictEqual(p.identities.calls.provision.length, 0);
        assert.strictEqual(p.links.links.length, 0);
        if (linkingFor) assert.deepStrictEqual(linkingFor.firstCall.args, [subject()], 'linkingFor gets the subject');
      });
    }

    it('provisions on the jit switch alone, and does not link to the identity with that email', async () => {
      const { p, a } = await bootOwn(() => ({ jit: true, byVerifiedEmail: false }));
      assert.notDeepStrictEqual(success(await signIn(p)).identity, a);
      assert.strictEqual(p.identities.calls.provision.length, 1);
    });

    it('links by email on the byVerifiedEmail switch alone', async () => {
      const { p, a } = await bootOwn(() => ({ jit: false, byVerifiedEmail: true }));
      assert.deepStrictEqual(success(await signIn(p)).identity, a);
      assert.strictEqual(p.identities.calls.provision.length, 0);
    });

    it('logs in an already linked subject without asking the switches', async () => {
      const { p, a, linkingFor } = await bootOwn(() => ({ jit: false, byVerifiedEmail: false }));
      await p.links.link(a, subject());
      assert.deepStrictEqual(success(await signIn(p)).identity, a);
      assert.strictEqual(linkingFor?.callCount, 0);
    });
  });

  describe('the session of the identity provider in the facts', () => {
    for (const [label, sid, facts] of [
      ['the sid of the ID token', 'idp-session-1', { provider: PROVIDER, sid: 'idp-session-1' }],
      ['the provider alone without a sid', undefined, { provider: PROVIDER }],
      ['the provider alone when the sid is no string', 42 as unknown as string, { provider: PROVIDER }],
    ] as const) {
      it(`keeps ${label}`, async () => {
        const sub = subject(sid === undefined ? {} : { sid });
        const p = await boot({}, sub);
        await p.links.link(await seed(p), sub);
        const r = success(await signIn(p));
        assert.deepStrictEqual((await p.sessions.restore(r.session!.id))?.facts.external, facts);
        assert.deepStrictEqual((await p.service.principalOf(r)).authn?.external, facts);
      });
    }

    it('is absent after a password login', async () => {
      const p = await boot({});
      await seed(p);
      const stored = await p.sessions.restore(success(await login(p)).session!.id);
      assert.ok(stored && !('external' in stored.facts));
    });
  });
});
