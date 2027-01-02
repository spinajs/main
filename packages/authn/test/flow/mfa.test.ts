import assert from 'node:assert/strict';
import 'mocha';
import { FakeMfaStep, fakeHash } from '@spinajs/authn-testing';
import { InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import { LogLevel } from '@spinajs/log-common';
import { setPastSchema } from '@spinajs/testing';

import { ConfiguredMfaPolicy, DefaultMfaPolicy, MfaEnrolmentMismatch, MfaEnrolments, MfaStep, MfaStepNotListed, RoleSource } from '../../src/index.js';
import type { IdentityRef, Principal } from '../../src/index.js';
import { KIT_MFA_STEP, bind, buildCore } from '../behaviour/harness.js';
import type { CoreOptions, CoreParts } from '../behaviour/harness.js';
import { useRecordedLog } from '../support/recorded-log.js';

const ALICE: IdentityRef = { type: 'user', id: 'alice' };
const PASSWORD = { method: 'password', strategy: 'local' };
const OIDC = { method: 'oidc', strategy: 'oidc:kit' };

class Roles extends RoleSource {
  readonly asked: Principal[] = [];
  constructor(private readonly roles: readonly string[] | Error) {
    super();
  }
  async rolesOf(p: Principal): Promise<readonly { role: string; requirePassword: boolean }[]> {
    this.asked.push(p);
    if (this.roles instanceof Error) throw this.roles;
    return this.roles.map((role) => ({ role, requirePassword: false }));
  }
}

/** Confirmed steps by identity id, as a store would report them. */
class Enrolments extends MfaEnrolments {
  readonly asked: IdentityRef[] = [];
  constructor(private readonly byId: Readonly<Record<string, readonly string[]>> | Error) {
    super();
  }
  async stepsOf(id: IdentityRef): Promise<readonly string[]> {
    this.asked.push(id);
    if (this.byId instanceof Error) throw this.byId;
    return this.byId[id.id] ?? [];
  }
  async stepNames(): Promise<readonly string[]> {
    if (this.byId instanceof Error) throw this.byId;
    return [...new Set(Object.values(this.byId).flat())];
  }
}

const BOB: IdentityRef = { type: 'user', id: 'bob' };

describe('MFA steps and DefaultMfaPolicy', function () {
  this.timeout(30000);

  let parts: CoreParts | undefined;

  afterEach(async () => {
    await parts?.dispose();
    parts = undefined;
  });

  /** The kit step 'fake' plus `extra`, listed in that order unless `steps` gives the list. */
  async function boot(opts: { extra?: MfaStep[]; steps?: unknown; mfa?: Record<string, unknown>; register?: CoreOptions['register'] } = {}): Promise<CoreParts> {
    const extra = opts.extra ?? [];
    const steps = 'steps' in opts ? opts.steps : [{ name: 'fake', service: KIT_MFA_STEP }, ...extra.map((s) => ({ name: s.name, service: `Step_${s.name}` }))];
    parts = await buildCore(
      {},
      {
        raw: { authn: { mfa: { ...(opts.mfa ?? {}), steps } } },
        register: (c) => {
          extra.forEach((s) => bind(c, MfaStep, `Step_${s.name}`, s));
          opts.register?.(c);
        },
      },
    );
    return parts;
  }

  const policyOf = async (p: CoreParts): Promise<DefaultMfaPolicy> => p.child.resolve(DefaultMfaPolicy);

  describe('authn.mfa.steps', () => {
    it('a ConfiguredMfaPolicy a factory returns has no steps to give', async () => {
      class Bare extends ConfiguredMfaPolicy {
        async required(): Promise<readonly string[]> {
          return [];
        }
      }
      await assert.rejects(new Bare().steps(), (e: Error) => e instanceof InvalidOperation && e.message.includes('was not created by DI'));
    });

    it('lists the steps by name, in list order', async () => {
      const second = new FakeMfaStep({ name: 'second' });
      const p = await boot({ extra: [second] });
      const steps = await (await policyOf(p)).steps();
      assert.deepStrictEqual([...steps.keys()], ['fake', 'second']);
      assert.strictEqual(steps.get('second'), second);
      assert.strictEqual(steps.get('recovery'), undefined);
      assert.strictEqual(steps.get('nope'), undefined);
    });

    it('is empty when authn.mfa.steps lists none', async () => {
      await boot({ steps: [] });
      assert.deepStrictEqual([...(await (await policyOf(parts!)).steps())], []);
    });

    it('fails boot on an unknown service, a name mismatch and a non-step', async () => {
      await assert.rejects(boot({ steps: [{ name: 'totp', service: 'TotpMfaStep' }] }), /authn\.mfa\.steps.*TotpMfaStep/);
      await assert.rejects(boot({ steps: [{ name: 'other', service: KIT_MFA_STEP }] }), /authn\.mfa\.steps.*"other".*"fake"/);
      await assert.rejects(
        boot({ steps: [{ name: 'x', service: 'NotAStep' }], register: (c) => bind(c, MfaStep, 'NotAStep', { name: 'x' }) }),
        (e) => e instanceof InvalidOption && e.message === 'authn.mfa.steps entry "x": the service is not an MfaStep',
      );
    });

    it('refuses an identical entry listed twice that comes past the schema (Configuration.set)', async () => {
      const p = await boot();
      setPastSchema(p.configuration, 'authn.mfa.steps', [
        { name: 'fake', service: KIT_MFA_STEP },
        { name: 'fake', service: KIT_MFA_STEP },
      ]);
      const fresh = p.child.child();
      try {
        await assert.rejects(fresh.resolve(DefaultMfaPolicy), (e: Error) => e instanceof InvalidOption && e.message === 'authn.mfa.steps lists name "fake" twice');
      } finally {
        await fresh.dispose();
      }
    });

    it('lists the steps once per policy: a later Configuration.set changes neither its steps nor what it requires', async () => {
      const p = await boot({ mfa: { policy: { force: true } } });
      const policy = await policyOf(p);
      const listed = await policy.steps();
      setPastSchema(p.configuration, 'authn.mfa.steps', []);
      assert.strictEqual(await policy.steps(), listed);
      assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), ['fake']);
    });
  });

  describe('DefaultMfaPolicy', () => {
    const logged = useRecordedLog();

    it('requires the enrolled steps, in list order, for a password login', async () => {
      const second = new FakeMfaStep({ name: 'second' });
      const p = await boot({ extra: [second] });
      const policy = await policyOf(p);
      assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), []);
      second.enrol(ALICE);
      assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), ['second']);
      p.step.enrol(ALICE);
      assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), ['fake', 'second']);
    });

    it('requires nothing for logins other than password, even when enrolled or forced (D13)', async () => {
      const p = await boot({ mfa: { policy: { force: true } } });
      p.step.enrol(ALICE);
      const policy = await policyOf(p);
      for (const method of ['oidc', 'key-challenge', 'token', 'jws']) assert.deepStrictEqual(await policy.required(ALICE, { method, strategy: 's' }), [], method);
    });

    it('under force requires the first step when none is enrolled', async () => {
      const second = new FakeMfaStep({ name: 'second' });
      const p = await boot({ extra: [second], mfa: { policy: { force: true } } });
      const policy = await policyOf(p);
      assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), ['fake']);
      second.enrol(ALICE);
      assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), ['second']);
    });

    it('accepts an empty step list while nothing is forced', async () => {
      const p = await boot({ steps: [] });
      assert.deepStrictEqual(await (await policyOf(p)).required(ALICE, PASSWORD), []);
    });

    it('reads force and methods when it decides, not at boot', async () => {
      const p = await boot();
      const policy = await policyOf(p);
      assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), []);
      p.configuration.set('authn.mfa.policy.force', true);
      assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), ['fake']);
      assert.deepStrictEqual(await policy.required(ALICE, OIDC), []);
      p.configuration.set('authn.mfa.policy.methods', ['password', 'oidc']);
      assert.deepStrictEqual(await policy.required(ALICE, OIDC), ['fake']);
    });

    describe('with the login methods of authn.mfa.policy.methods', () => {
      it('asks the listed methods for the enrolled steps and leaves the others alone', async () => {
        const p = await boot({ mfa: { policy: { methods: ['password', 'oidc'] } } });
        const policy = await policyOf(p);
        assert.deepStrictEqual(await policy.required(ALICE, OIDC), [], 'an identity without an enrolment');
        p.step.enrol(ALICE);
        for (const login of [PASSWORD, OIDC]) assert.deepStrictEqual(await policy.required(ALICE, login), ['fake'], login.method);
        for (const method of ['key-challenge', 'token', 'jws']) assert.deepStrictEqual(await policy.required(ALICE, { method, strategy: 's' }), [], method);
      });

      it('exempts password logins when the list leaves password out', async () => {
        const p = await boot({ mfa: { policy: { methods: ['oidc'] } } });
        p.step.enrol(ALICE);
        const policy = await policyOf(p);
        assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), []);
        assert.deepStrictEqual(await policy.required(ALICE, OIDC), ['fake']);
      });

      for (const [title, policy, status, steps] of [
        ['gives an OIDC login of an enrolled identity a session at aal1 by default', {}, 'success', []],
        ['gives it a pending session when oidc is listed', { methods: ['password', 'oidc'] }, 'mfa_required', ['fake']],
      ] as const) {
        it(title, async () => {
          const p = await boot({ mfa: { policy } });
          const id = p.identities.add({ login: 'alice@example.test' });
          const subject = { provider: 'kit-idp', subject: 'alice-sub' };
          await p.links.link(id, subject);
          p.externalSubjects.set(subject.subject, subject);
          p.step.enrol(id);

          const r = await p.service.authenticate({ kind: 'external', provider: 'kit-idp', payload: { subject: subject.subject } }, { now: new Date(), purpose: 'login' });

          assert.strictEqual(r.status, status, JSON.stringify(r));
          if (r.status === 'success') assert.deepStrictEqual([r.facts.method, r.facts.assurance, r.facts.mfa], ['oidc', 'aal1', []]);
          if (r.status === 'mfa_required') assert.deepStrictEqual([...r.steps], steps);
          assert.strictEqual(p.events.ofType('login').some((e) => e.outcome === 'success'), status === 'success');
        });
      }
    });

    it('fails boot when forceForRoles is set and no RoleSource is registered', async () => {
      await assert.rejects(boot({ mfa: { policy: { forceForRoles: ['admin'] } } }), /forceForRoles.*RoleSource/);
    });

    it('under forceForRoles requires the first step for holders of a listed role', async () => {
      const admin = new Roles(['admin']);
      let p = await boot({ mfa: { policy: { forceForRoles: ['admin'] } }, register: (c) => bind(c, RoleSource, 'KitRoles', admin) });
      assert.deepStrictEqual(await (await policyOf(p)).required(ALICE, PASSWORD), ['fake']);
      assert.deepStrictEqual(
        admin.asked.map((x) => [x.type, x.id]),
        [['user', 'alice']],
      );
      assert.deepStrictEqual(await (await policyOf(p)).required(ALICE, { method: 'oidc', strategy: 'o' }), [], 'password logins only (D13)');
      await p.dispose();
      p = await boot({ mfa: { policy: { forceForRoles: ['admin'] } }, register: (c) => bind(c, RoleSource, 'KitRoles', new Roles(['editor'])) });
      assert.deepStrictEqual(await (await policyOf(p)).required(ALICE, PASSWORD), []);
      p.step.enrol(ALICE);
      assert.deepStrictEqual(await (await policyOf(p)).required(ALICE, PASSWORD), ['fake'], 'enrolled steps still count');
    });

    it('requires the first step when the RoleSource fails', async () => {
      const p = await boot({ mfa: { policy: { forceForRoles: ['admin'] } }, register: (c) => bind(c, RoleSource, 'KitRoles', new Roles(new Error('down'))) });
      assert.deepStrictEqual(await (await policyOf(p)).required(ALICE, PASSWORD), ['fake']);
    });

    it('warns when the roles cannot be read, naming the error class only', async () => {
      const p = await boot({ mfa: { policy: { forceForRoles: ['admin'] } }, register: (c) => bind(c, RoleSource, 'KitRoles', new Roles(new RangeError('no domain "tenat"'))) });
      await (await policyOf(p)).required(ALICE, PASSWORD);
      const lines = logged('authn-mfa');
      assert.deepStrictEqual(
        lines.map((l) => [l.Level, l.Variables.errorClass]),
        [[LogLevel.Warn, 'RangeError']],
      );
      assert.ok(lines[0].Variables.message.includes('authn.mfa.policy.forceForRoles') && lines[0].Variables.message.includes('RangeError'), lines[0].Variables.message);
      assert.ok(!JSON.stringify(lines[0].Variables).includes('tenat'), 'no field of the entry carries the text of the error');
    });

    describe('enrolments in steps authn.mfa.steps does not list', () => {
      const withEnrolments =
        (...sources: Enrolments[]) =>
        (c: Parameters<NonNullable<CoreOptions['register']>>[0]): void =>
          sources.forEach((s, i) => bind(c, MfaEnrolments, `KitEnrolments${i}`, s));

      async function refusedWith(p: Promise<readonly string[]>, steps: string[]): Promise<void> {
        await assert.rejects(p, (e: unknown) => {
          assert.ok(e instanceof MfaStepNotListed, String(e));
          assert.deepStrictEqual([...e.steps], steps);
          return true;
        });
      }

      it('refuses a password login of an identity enrolled only in unlisted steps, naming them', async () => {
        const p = await boot({ steps: [], register: withEnrolments(new Enrolments({ alice: ['totp', 'webauthn'] })) });
        const policy = await policyOf(p);
        await refusedWith(policy.required(ALICE, PASSWORD), ['totp', 'webauthn']);
        assert.deepStrictEqual(await policy.required(BOB, PASSWORD), [], 'an identity without an enrolment');
      });

      it('refuses when some steps are listed but the identity is enrolled in none of them', async () => {
        const p = await boot({ register: withEnrolments(new Enrolments({ alice: ['totp'], bob: ['fake'] })) });
        const policy = await policyOf(p);
        await refusedWith(policy.required(ALICE, PASSWORD), ['totp']);
        await assert.rejects(policy.required(BOB, PASSWORD), MfaEnrolmentMismatch, 'a row of a listed step that step does not see');
      });

      it('refuses when a source reports a listed step that step says the identity is not enrolled in (a store mismatch)', async () => {
        const p = await boot({ register: withEnrolments(new Enrolments({ bob: ['fake'] })) });
        const policy = await policyOf(p);
        await assert.rejects(policy.required(BOB, PASSWORD), (e: unknown) => {
          assert.ok(e instanceof MfaEnrolmentMismatch, String(e));
          assert.deepStrictEqual([...e.steps], ['fake']);
          return true;
        });
        assert.deepStrictEqual(await policy.required(ALICE, PASSWORD), [], 'an identity without an enrolment');
      });

      it('names the unlisted steps when a source reports both an unlisted and a mismatched listed step', async () => {
        const p = await boot({ register: withEnrolments(new Enrolments({ alice: ['fake', 'totp'] })) });
        await refusedWith((await policyOf(p)).required(ALICE, PASSWORD), ['totp']);
      });

      it('refuses under force and forceForRoles instead of requiring the first step', async () => {
        let p = await boot({ mfa: { policy: { force: true } }, register: withEnrolments(new Enrolments({ alice: ['totp'] })) });
        await refusedWith((await policyOf(p)).required(ALICE, PASSWORD), ['totp']);
        assert.deepStrictEqual(await (await policyOf(p)).required(BOB, PASSWORD), ['fake']);
        await p.dispose();
        const enrolments = withEnrolments(new Enrolments({ alice: ['totp'] }));
        p = await boot({
          mfa: { policy: { forceForRoles: ['admin'] } },
          register: (c) => {
            bind(c, RoleSource, 'KitRoles', new Roles(['admin']));
            enrolments(c);
          },
        });
        await refusedWith((await policyOf(p)).required(ALICE, PASSWORD), ['totp']);
      });

      it('requires the enrolled listed steps without asking the sources', async () => {
        const source = new Enrolments({ alice: ['totp'] });
        const p = await boot({ register: withEnrolments(source) });
        p.step.enrol(ALICE);
        assert.deepStrictEqual(await (await policyOf(p)).required(ALICE, PASSWORD), ['fake']);
        assert.deepStrictEqual(source.asked, []);
      });

      it('refuses an OIDC login as well once authn.mfa.policy.methods lists oidc', async () => {
        const p = await boot({ mfa: { policy: { methods: ['password', 'oidc'] } }, register: withEnrolments(new Enrolments({ alice: ['webauthn'] })) });
        await refusedWith((await policyOf(p)).required(ALICE, OIDC), ['webauthn']);
      });

      it('asks every source and refuses on the steps of any', async () => {
        const p = await boot({ steps: [], register: withEnrolments(new Enrolments({}), new Enrolments({ alice: ['totp'] }), new Enrolments({ alice: ['totp'] })) });
        await refusedWith((await policyOf(p)).required(ALICE, PASSWORD), ['totp']);
      });

      it('fails closed when a source throws: the error reaches the caller', async () => {
        const p = await boot({ steps: [], register: withEnrolments(new Enrolments(new RangeError('store down'))) });
        await assert.rejects((await policyOf(p)).required(ALICE, PASSWORD), RangeError);
      });

      it('leaves logins other than password alone, asking nothing (D13)', async () => {
        const source = new Enrolments({ alice: ['totp'] });
        const p = await boot({ steps: [], register: withEnrolments(source) });
        for (const method of ['oidc', 'key-challenge', 'token', 'jws']) assert.deepStrictEqual(await (await policyOf(p)).required(ALICE, { method, strategy: 's' }), [], method);
        assert.deepStrictEqual(source.asked, []);
      });
    });

    it('drives the login flow: a forced login gets a pending session', async () => {
      const p = await boot({ mfa: { policy: { force: true } } });
      const id = p.identities.add({ login: 'alice@example.test' });
      await p.passwords.set(id, fakeHash('Alice-Pass-1234'));
      const r = await p.service.authenticate({ kind: 'password', login: 'alice@example.test', password: 'Alice-Pass-1234' }, { now: new Date(), purpose: 'login' });
      assert.strictEqual(r.status, 'mfa_required', JSON.stringify(r));
    });
  });
});
