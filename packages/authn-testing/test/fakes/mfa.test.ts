import assert from 'node:assert/strict';
import 'mocha';
import { runAuthnBehaviour } from '../../src/behaviour/index.js';
import type { HarnessFactory } from '../../src/behaviour/index.js';
import { EnrolledMfaPolicy, FakeIdentityStore, FakeMfaStep, MemoryMfaEnrolmentMarks, MemoryPasswordCredentialStore, fakeSeedPort } from '../../src/fakes/index.js';

const A = { type: 'user', id: 'a' };
const B = { type: 'user', id: 'b' };

const stepHarness: HarnessFactory = () => {
  const step = new FakeMfaStep();
  return { seed: fakeSeedPort(new FakeIdentityStore(), new MemoryPasswordCredentialStore()), mfa: { step, enrol: async (id) => step.enrol(id), code: async (id) => step.nextCode(id) } };
};

describe('FakeMfaStep', () => {
  runAuthnBehaviour(['A10'], stepHarness, { facets: ['A10/step'], claim: ['A10/step'] });

  it('names the step and refuses the name recovery', () => {
    assert.equal(new FakeMfaStep().name, 'fake');
    assert.equal(new FakeMfaStep({ name: 'totp' }).name, 'totp');
    assert.throws(() => new FakeMfaStep({ name: 'recovery' }));
  });

  it('accepts a scripted code once and only for an enrolled identity', async () => {
    const s = new FakeMfaStep();
    const early = s.nextCode(A);
    assert.equal(await s.verify(A, early), false);
    s.enrol(A);
    assert.equal(await s.enrolled(A), true);
    assert.equal(await s.verify(A, early), true);
    assert.equal(await s.verify(A, early), false);
    const code = s.nextCode(A);
    assert.equal(await s.verify(B, code), false);
    assert.equal(await s.verify(A, '000000x'), false);
    assert.deepEqual(
      s.verifyCalls.map((c) => c.response),
      [early, early, early, code, '000000x'],
    );
  });

  it('enrols through begin and confirm and returns recovery codes', async () => {
    const s = new FakeMfaStep({ recoveryCodes: 3 });
    const { provisioning } = await s.beginEnrolment(A);
    const code = new URL(provisioning).searchParams.get('code')!;
    assert.match(provisioning, /^fake:\/\/enrol\?code=\d{6}$/);
    assert.deepEqual(await s.confirmEnrolment(A, 'wrong'), {});
    assert.equal(await s.enrolled(A), false);
    const res = await s.confirmEnrolment(A, code);
    assert.equal(res.recoveryCodes?.length, 3);
    assert.equal(await s.enrolled(A), true);
    assert.deepEqual(await s.confirmEnrolment(A, code), {});
  });

  it('verify never takes a recovery code; recovery codes are single use', async () => {
    const s = new FakeMfaStep();
    s.enrol(A);
    const codes = await s.regenerateRecoveryCodes!(A);
    assert.equal(codes.length, 10);
    assert.equal(await s.verify(A, codes[0]), false);
    assert.equal(await s.verifyRecovery!(A, codes[0]), true);
    assert.equal(await s.verifyRecovery!(A, codes[0]), false);
    assert.equal(await s.verifyRecovery!(B, codes[1]), false);
  });

  it('regenerating voids the old recovery codes', async () => {
    const s = new FakeMfaStep({ recoveryCodes: 2 });
    s.enrol(A);
    const old = await s.regenerateRecoveryCodes!(A);
    const fresh = await s.regenerateRecoveryCodes!(A);
    assert.equal(await s.verifyRecovery!(A, old[0]), false);
    assert.equal(await s.verifyRecovery!(A, fresh[0]), true);
  });

  it('recoveryCodes false leaves the optional members undefined', async () => {
    const s = new FakeMfaStep({ recoveryCodes: false });
    assert.equal(typeof s.verifyRecovery, 'undefined');
    assert.equal(typeof s.regenerateRecoveryCodes, 'undefined');
    assert.equal(Object.prototype.hasOwnProperty.call(s, 'verifyRecovery'), false);
    const { provisioning } = await s.beginEnrolment(A);
    assert.deepEqual(await s.confirmEnrolment(A, new URL(provisioning).searchParams.get('code')!), {});
  });

  it('disable clears enrolment, codes and recovery codes', async () => {
    const s = new FakeMfaStep();
    s.enrol(A);
    const code = s.nextCode(A);
    const [rec] = await s.regenerateRecoveryCodes!(A);
    await s.disable(A);
    assert.equal(await s.enrolled(A), false);
    s.enrol(A);
    assert.equal(await s.verify(A, code), false);
    assert.equal(await s.verifyRecovery!(A, rec), false);
  });
});

describe('FakeMfaStep challenge', () => {
  const ctx = { now: new Date(0), purpose: 'login' as const };

  it('has no challenge unless asked for', () => {
    assert.equal(new FakeMfaStep().challenge, undefined);
  });

  it('records each challenge when asked for one', async () => {
    const s = new FakeMfaStep({ name: 'mail', challenge: true });
    await s.challenge!(A, ctx);
    await s.challenge!(B, ctx);
    assert.deepEqual(
      s.challenges.map((c) => c.id),
      [A, B],
    );
    assert.equal(s.challenges[0].ctx, ctx);
  });
});

describe('MemoryMfaEnrolmentMarks', () => {
  it('marks once per identity and step, and unmarks', async () => {
    const marks = new MemoryMfaEnrolmentMarks();
    assert.equal(await marks.has(A, 'email-code'), false);
    assert.equal(await marks.mark(A, 'email-code'), true);
    assert.equal(await marks.mark(A, 'email-code'), false);
    assert.equal(await marks.has(A, 'email-code'), true);
    assert.equal(await marks.has(B, 'email-code'), false);
    assert.equal(await marks.has(A, 'totp'), false);
    await marks.unmark(A, 'email-code');
    assert.equal(await marks.has(A, 'email-code'), false);
    assert.equal(await marks.mark(A, 'email-code'), true);
  });
});

describe('EnrolledMfaPolicy', () => {
  it('requires the enrolled steps for the configured methods only', async () => {
    const totp = new FakeMfaStep({ name: 'totp' });
    const mail = new FakeMfaStep({ name: 'mail' });
    const policy = new EnrolledMfaPolicy([totp, mail]);
    assert.deepEqual(await policy.required(A, { method: 'password', strategy: 'local' }), []);
    totp.enrol(A);
    assert.deepEqual(await policy.required(A, { method: 'password', strategy: 'local' }), ['totp']);
    mail.enrol(A);
    assert.deepEqual(await policy.required(A, { method: 'password', strategy: 'local' }), ['totp', 'mail']);
    assert.deepEqual(await policy.required(A, { method: 'oidc', strategy: 'x' }), []);
    assert.deepEqual(await new EnrolledMfaPolicy([totp], { methods: ['oidc'] }).required(A, { method: 'oidc', strategy: 'x' }), ['totp']);
  });
});
