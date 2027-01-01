import 'mocha';
import assert from 'node:assert/strict';
import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, InvalidOption, UnexpectedServerError } from '@spinajs/exceptions';
import { DbMfaStore, DbRecoveryCodeStore } from '@spinajs/authn-orm';
import { IdentityStore, MfaSecretStore, MfaStep, RecoveryCodeStore } from '@spinajs/authn/contracts';
import type { IdentityRef, IdentityStatus, MfaRecord } from '@spinajs/authn/contracts';
import { base32Decode, FakeClock, MemoryRecoveryCodeStore, parseOtpauth, totp, totpFromProvisioning } from '@spinajs/authn-testing';
import { cipherKeyRingFrom } from '@spinajs/util/crypto';
import { MemoryMfaSecretStore } from '../../src/store/index.js';
import { TotpAlreadyEnrolled, TotpEnrolmentChanged, TotpInvalidCode, TotpMfaStep, TotpNotBegun, TotpRecoveryCodesNotIssued } from '../../src/step/index.js';
import { KEY, totpApp, totpStep } from './support/totp-app.js';
import type { TotpAppOptions } from './support/totp-app.js';
import { disposeTestApps } from '@spinajs/testing';

const ALICE: IdentityRef = { type: 'user', id: '00000000-0000-4000-8000-000000000001' };
const SECOND = 1000;
const START = new Date('2026-10-04T10:00:00Z');

class Identities extends IdentityStore {
  constructor(private readonly shown: { email?: string; name?: string }) {
    super();
  }
  async findByLogin(): Promise<IdentityRef | null> {
    return null;
  }
  async status(): Promise<IdentityStatus> {
    return { exists: true, active: true, banned: false, deleted: false };
  }
  async display(): Promise<{ email?: string; name?: string }> {
    return this.shown;
  }
}

class CountingStore extends MemoryMfaSecretStore {
  calls = 0;
  async get(id: IdentityRef, step: string): Promise<MfaRecord | null> {
    this.calls++;
    return super.get(id, step);
  }
  async acceptStep(id: IdentityRef, step: string, timeStep: number): Promise<boolean> {
    this.calls++;
    return super.acceptStep(id, step, timeStep);
  }
}

/** Runs `hook` once, inside the next call of `method`, before the store does its work. */
class InterleavingStore extends MemoryMfaSecretStore {
  private armed: { method: 'acceptStep' | 'confirm'; hook: () => Promise<unknown> } | null = null;

  arm(method: 'acceptStep' | 'confirm', hook: () => Promise<unknown>): void {
    this.armed = { method, hook };
  }

  private async fire(method: 'acceptStep' | 'confirm'): Promise<void> {
    const armed = this.armed;
    if (armed?.method === method) {
      this.armed = null;
      await armed.hook();
    }
  }

  async acceptStep(id: IdentityRef, step: string, timeStep: number): Promise<boolean> {
    await this.fire('acceptStep');
    return super.acceptStep(id, step, timeStep);
  }

  async confirm(id: IdentityRef, step: string, expectedSecretEnc: string): Promise<boolean> {
    await this.fire('confirm');
    return super.confirm(id, step, expectedSecretEnc);
  }

  private held: { entered: () => void; released: Promise<void> } | null = null;

  /** Stops the next put until `release`; `entered` resolves once that put is waiting. */
  holdPut(): { entered: Promise<void>; release: () => void } {
    let release = () => {};
    let entered = () => {};
    const enteredP = new Promise<void>((r) => (entered = r));
    const released = new Promise<void>((r) => (release = r));
    this.held = { entered, released };
    return { entered: enteredP, release };
  }

  async put(id: IdentityRef, step: string, secretEnc: string, keyId: string): Promise<boolean> {
    const held = this.held;
    if (held) {
      this.held = null;
      held.entered();
      await held.released;
    }
    return super.put(id, step, secretEnc, keyId);
  }
}

describe('v3 step: TotpMfaStep', () => {
  let clock: FakeClock;
  let store: MemoryMfaSecretStore;
  let codes: MemoryRecoveryCodeStore;

  const make = (over: TotpAppOptions = {}) => totpStep({ store, recoveryCodes: codes, ...over });

  /** Begins and confirms, returning the provisioning URI; leaves the clock at START. */
  async function enrol(step: TotpMfaStep): Promise<string> {
    const { provisioning } = await step.beginEnrolment(ALICE);
    await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now()));
    return provisioning;
  }

  beforeEach(() => {
    clock = new FakeClock(START);
    clock.install();
    store = new MemoryMfaSecretStore();
    codes = new MemoryRecoveryCodeStore();
  });

  afterEach(async () => {
    clock.uninstall();
    await disposeTestApps();
  });

  it("is the MfaStep 'totp' and stores secrets", async () => {
    const step = await make();
    assert.ok(step instanceof MfaStep);
    assert.strictEqual(step.name, 'totp');
    assert.strictEqual(step.storesSecrets, true);
  });

  it('SR-09 TOTP secret encrypted at rest', async () => {
    const step = await make();
    const keyId = cipherKeyRingFrom({ secret: KEY }, 'authn.mfa.encryptionKey').currentKeyId;
    const check = (row: MfaRecord | null, secret: string, when: string) => {
      assert.ok(row, when);
      const raw = base32Decode(secret);
      assert.strictEqual(raw.length, 20, 'a 160-bit secret');
      assert.ok(!row.secretEnc.toUpperCase().includes(secret.toUpperCase()), `${when}: no base32 secret`);
      assert.ok(!row.secretEnc.toLowerCase().includes(raw.toString('hex')), `${when}: no hex secret`);
      assert.ok(!row.secretEnc.includes(raw.toString('base64')), `${when}: no base64 secret`);
      assert.ok(!row.secretEnc.includes(raw.toString('base64url')), `${when}: no base64url secret`);
      assert.strictEqual(row.keyId, keyId, `${when}: the configured key id`);
    };
    const { provisioning } = await step.beginEnrolment(ALICE);
    const { secret } = parseOtpauth(provisioning);
    check(await store.get(ALICE, 'totp'), secret, 'after begin');
    await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now()));
    check(await store.get(ALICE, 'totp'), secret, 'after confirm');
  });

  it('SR-15 a code is accepted once', async () => {
    const step = await make();
    const provisioning = await enrol(step);
    clock.tick(30 * SECOND);
    const code = totpFromProvisioning(provisioning, clock.now());
    assert.strictEqual(await step.verify(ALICE, code), true);
    assert.strictEqual(await step.verify(ALICE, code), false, 'the same code a second time');
  });

  it('SR-15 a code from an older time step is refused after a newer one', async () => {
    const step = await make();
    const provisioning = await enrol(step);
    clock.tick(60 * SECOND);
    const now = clock.now();
    const cNew = totpFromProvisioning(provisioning, now);
    const cOld = totpFromProvisioning(provisioning, new Date(now.getTime() - 30 * SECOND));
    assert.notStrictEqual(cNew, cOld);
    assert.strictEqual(await step.verify(ALICE, cNew), true);
    assert.strictEqual(await step.verify(ALICE, cOld), false, 'a code of an earlier time step');
  });

  it('accepts a code of the previous step inside the window, a code outside it never', async () => {
    const step = await make();
    const provisioning = await enrol(step);
    clock.tick(90 * SECOND);
    const now = clock.now().getTime();
    assert.strictEqual(await step.verify(ALICE, totpFromProvisioning(provisioning, new Date(now - 60 * SECOND))), false, 'two steps back');
    assert.strictEqual(await step.verify(ALICE, totpFromProvisioning(provisioning, new Date(now - 30 * SECOND))), true, 'one step back');
    assert.strictEqual(await step.verify(ALICE, totpFromProvisioning(provisioning, new Date(now))), true, 'the current step');
  });

  it('strips whitespace from a code', async () => {
    const step = await make();
    const provisioning = await enrol(step);
    clock.tick(30 * SECOND);
    const code = totpFromProvisioning(provisioning, clock.now());
    assert.strictEqual(await step.verify(ALICE, ` ${code.slice(0, 3)} ${code.slice(3)}\n`), true);
  });

  it('enrolled is false before confirmation and true after', async () => {
    const step = await make();
    assert.strictEqual(await step.enrolled(ALICE), false);
    const { provisioning } = await step.beginEnrolment(ALICE);
    assert.strictEqual(await step.enrolled(ALICE), false);
    await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now()));
    assert.strictEqual(await step.enrolled(ALICE), true);
  });

  it('begin refuses when enrolled', async () => {
    const step = await make();
    await enrol(step);
    const before = await store.get(ALICE, 'totp');
    await assert.rejects(step.beginEnrolment(ALICE), InvalidOperation);
    assert.deepStrictEqual(await store.get(ALICE, 'totp'), before);
  });

  it('begin replaces a pending secret', async () => {
    const step = await make();
    const first = await step.beginEnrolment(ALICE);
    const second = await step.beginEnrolment(ALICE);
    assert.notStrictEqual(parseOtpauth(first.provisioning).secret, parseOtpauth(second.provisioning).secret);
    await assert.rejects(step.confirmEnrolment(ALICE, totpFromProvisioning(first.provisioning, clock.now())), InvalidArgument, 'the replaced secret');
    await step.confirmEnrolment(ALICE, totpFromProvisioning(second.provisioning, clock.now()));
    assert.strictEqual(await step.enrolled(ALICE), true);
  });

  it('confirm with a wrong code throws InvalidArgument and stays pending', async () => {
    const step = await make();
    const { provisioning } = await step.beginEnrolment(ALICE);
    const right = totpFromProvisioning(provisioning, clock.now());
    const wrong = right === '000000' ? '111111' : '000000';
    for (const bad of [wrong, 'abcdef', '', '12345']) {
      await assert.rejects(step.confirmEnrolment(ALICE, bad), InvalidArgument, bad);
    }
    const row = await store.get(ALICE, 'totp');
    assert.strictEqual(row?.confirmedAt, null);
    assert.strictEqual(row?.lastStep, null);
    await step.confirmEnrolment(ALICE, right);
    assert.strictEqual(await step.enrolled(ALICE), true);
  });

  it('confirm without begin or after confirmation throws InvalidOperation', async () => {
    const step = await make();
    await assert.rejects(step.confirmEnrolment(ALICE, '123456'), InvalidOperation);
    const provisioning = await enrol(step);
    clock.tick(30 * SECOND);
    await assert.rejects(step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now())), InvalidOperation);
  });

  it('confirm consumes its time step', async () => {
    const step = await make();
    const { provisioning } = await step.beginEnrolment(ALICE);
    const code = totpFromProvisioning(provisioning, clock.now());
    await step.confirmEnrolment(ALICE, code);
    assert.strictEqual(await step.verify(ALICE, code), false);
  });

  it('verify refuses a begun but unconfirmed enrolment and does not spend the code', async () => {
    const step = await make();
    const { provisioning } = await step.beginEnrolment(ALICE);
    const code = totpFromProvisioning(provisioning, clock.now());
    assert.strictEqual(await step.verify(ALICE, code), false);
    assert.strictEqual((await store.get(ALICE, 'totp'))?.lastStep, null);
    await step.confirmEnrolment(ALICE, code);
  });

  it('verify is false without an enrolment', async () => {
    assert.strictEqual(await (await make()).verify(ALICE, '123456'), false);
  });

  it('verify refuses non-digit or wrong-length input without touching the store', async () => {
    const counting = new CountingStore();
    const step = await make({ store: counting });
    const provisioning = await enrol(step);
    clock.tick(30 * SECOND);
    const code = totpFromProvisioning(provisioning, clock.now());
    counting.calls = 0;
    for (const bad of ['', '   ', code.slice(1), code + '0', 'abcdef', '12a456', '１２３４５６', 'AAAA-BBBB-CCCC-DDDD', null as unknown as string]) {
      assert.strictEqual(await step.verify(ALICE, bad), false, String(bad));
    }
    assert.strictEqual(counting.calls, 0);
    assert.strictEqual(await step.verify(ALICE, code), true, 'the code was not spent');
  });

  it('disable removes the enrolment', async () => {
    const step = await make();
    const provisioning = await enrol(step);
    clock.tick(30 * SECOND);
    const code = totpFromProvisioning(provisioning, clock.now());
    await step.disable(ALICE);
    assert.strictEqual(await store.get(ALICE, 'totp'), null);
    assert.strictEqual(await step.enrolled(ALICE), false);
    assert.strictEqual(await step.verify(ALICE, code), false);
    await step.disable(ALICE);
  });

  it('the provisioning URI carries issuer, label, algorithm, digits and period', async () => {
    const step = await make({ totp: { issuer: 'Acme', algorithm: 'SHA256', digits: 8, period: 60 }, identities: new Identities({ email: 'alice@example.com', name: 'Alice' }) });
    const { provisioning } = await step.beginEnrolment(ALICE);
    const url = new URL(provisioning);
    assert.strictEqual(url.protocol, 'otpauth:');
    assert.strictEqual(url.host, 'totp');
    assert.strictEqual(decodeURIComponent(url.pathname), '/Acme:alice@example.com');
    assert.strictEqual(url.searchParams.get('issuer'), 'Acme');
    const p = parseOtpauth(provisioning);
    assert.deepStrictEqual({ algorithm: p.algorithm, digits: p.digits, period: p.period }, { algorithm: 'SHA256', digits: 8, period: 60 });
    const code = totp(p.secret, clock.now(), p);
    assert.strictEqual(code.length, 8);
    await step.confirmEnrolment(ALICE, code);
    assert.strictEqual(await step.enrolled(ALICE), true);
  });

  it('labels with the name without an email, and with the id without an identity store', async () => {
    const named = await (await make({ identities: new Identities({ name: 'Alice' }) })).beginEnrolment(ALICE);
    assert.strictEqual(decodeURIComponent(new URL(named.provisioning).pathname), '/SpinaJS:Alice');
    const bare = await (await make({ store: new MemoryMfaSecretStore() })).beginEnrolment(ALICE);
    assert.strictEqual(decodeURIComponent(new URL(bare.provisioning).pathname), `/SpinaJS:${ALICE.id}`);
  });

  it('a row that does not decrypt is a server fault, not a wrong code', async () => {
    const step = await make();
    const provisioning = await enrol(step);
    const row = (await store.get(ALICE, 'totp'))!;
    const parts = row.secretEnc.split('.');
    const ct = Buffer.from(parts[3], 'base64url');
    ct[0] ^= 1;
    const damaged = [...parts.slice(0, 3), ct.toString('base64url')].join('.');
    await store.remove(ALICE, 'totp');
    await store.put(ALICE, 'totp', damaged, row.keyId);
    await store.confirm(ALICE, 'totp', damaged);
    clock.tick(30 * SECOND);
    const code = totpFromProvisioning(provisioning, clock.now());
    const { secret } = parseOtpauth(provisioning);
    const serverFault = (e: Error) => e instanceof UnexpectedServerError && e.cause instanceof InvalidArgument && !`${e.message} ${e.cause.message}`.includes(secret);
    await assert.rejects(step.verify(ALICE, code), serverFault);

    await store.remove(ALICE, 'totp');
    await store.put(ALICE, 'totp', damaged, row.keyId);
    await assert.rejects(step.confirmEnrolment(ALICE, code), serverFault);
    await store.put(ALICE, 'totp', row.secretEnc, 'unknown-key-id');
    await assert.rejects(step.confirmEnrolment(ALICE, code), serverFault);
  });

  it('SR-15 two parallel verifies of one code give one success', async () => {
    const step = await make();
    const provisioning = await enrol(step);
    clock.tick(30 * SECOND);
    const code = totpFromProvisioning(provisioning, clock.now());
    const results = await Promise.all([step.verify(ALICE, code), step.verify(ALICE, code), step.verify(ALICE, code)]);
    assert.strictEqual(results.filter(Boolean).length, 1);
  });

  it('confirm fails closed when a begin replaces the secret before its time step is spent', async () => {
    const racing = new InterleavingStore();
    const step = await make({ store: racing });
    const { provisioning } = await step.beginEnrolment(ALICE);
    const s1 = (await racing.get(ALICE, 'totp'))!.secretEnc;
    racing.arm('acceptStep', () => step.beginEnrolment(ALICE));
    await assert.rejects(step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now())), InvalidOperation);
    assert.strictEqual(await step.enrolled(ALICE), false);
    const row = await racing.get(ALICE, 'totp');
    assert.ok(row && row.secretEnc !== s1, "the begin's pending row stays");
    assert.deepStrictEqual(codes.hashes(ALICE), []);
  });

  it('confirm fails closed when a begin replaces the secret before it is confirmed', async () => {
    const racing = new InterleavingStore();
    const step = await make({ store: racing });
    const { provisioning } = await step.beginEnrolment(ALICE);
    const s1 = (await racing.get(ALICE, 'totp'))!.secretEnc;
    racing.arm('confirm', () => step.beginEnrolment(ALICE));
    await assert.rejects(step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now())), InvalidOperation);
    assert.strictEqual(await step.enrolled(ALICE), false);
    const row = await racing.get(ALICE, 'totp');
    assert.ok(row && row.secretEnc !== s1 && row.confirmedAt === null, "the begin's pending row stays");
    assert.deepStrictEqual(codes.hashes(ALICE), []);
  });

  it('a stalled confirm never removes an enrolment another confirm completed', async () => {
    const racing = new InterleavingStore();
    const step = await make({ store: racing });
    const first = await step.beginEnrolment(ALICE);
    clock.tick(30 * SECOND);
    let second: { recoveryCodes?: readonly string[] } = {};
    let s2 = '';
    racing.arm('acceptStep', async () => {
      const { provisioning } = await step.beginEnrolment(ALICE);
      s2 = (await racing.get(ALICE, 'totp'))!.secretEnc;
      second = await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, new Date(clock.now().getTime() - 30 * SECOND)));
    });
    await assert.rejects(step.confirmEnrolment(ALICE, totpFromProvisioning(first.provisioning, clock.now())), InvalidOperation);
    const row = await racing.get(ALICE, 'totp');
    assert.ok(row?.confirmedAt);
    assert.strictEqual(row.secretEnc, s2);
    assert.strictEqual(await step.enrolled(ALICE), true);
    assert.strictEqual(second.recoveryCodes?.length, 10);
    assert.strictEqual(await step.verifyRecovery(ALICE, second.recoveryCodes![0]), true, 'the codes the winner showed are live');
  });

  it('a double confirm with codes of two time steps succeeds once and issues one set', async () => {
    const step = await make();
    const { provisioning } = await step.beginEnrolment(ALICE);
    clock.tick(30 * SECOND);
    const now = clock.now().getTime();
    const older = totpFromProvisioning(provisioning, new Date(now - 30 * SECOND));
    const newer = totpFromProvisioning(provisioning, new Date(now));
    const results = await Promise.allSettled([step.confirmEnrolment(ALICE, older), step.confirmEnrolment(ALICE, newer)]);
    const won = results.filter((r) => r.status === 'fulfilled');
    assert.strictEqual(won.length, 1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(lost.reason instanceof TotpAlreadyEnrolled || lost.reason instanceof TotpInvalidCode, String(lost.reason));
    const shown = (won[0] as PromiseFulfilledResult<{ recoveryCodes?: readonly string[] }>).value.recoveryCodes!;
    assert.strictEqual(shown.length, 10);
    assert.strictEqual(codes.hashes(ALICE).length, 10);
    for (const code of shown) {
      assert.strictEqual(await step.verifyRecovery(ALICE, code), true);
    }
  });

  it('a begin whose put lands after a confirmation leaves the enrolment intact', async () => {
    const racing = new InterleavingStore();
    const step = await make({ store: racing });
    const { provisioning } = await step.beginEnrolment(ALICE);
    const hold = racing.holdPut();
    const late = step.beginEnrolment(ALICE);
    await hold.entered;
    await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now()));
    const confirmed = await racing.get(ALICE, 'totp');
    hold.release();
    await assert.rejects(late, InvalidOperation);
    assert.deepStrictEqual(await racing.get(ALICE, 'totp'), confirmed);
    assert.strictEqual(await step.enrolled(ALICE), true);
  });

  it('a confirm that loses to one of the same secret says the enrolment is confirmed', async () => {
    const racing = new InterleavingStore();
    const step = await make({ store: racing });
    const { provisioning } = await step.beginEnrolment(ALICE);
    clock.tick(30 * SECOND);
    const now = clock.now().getTime();
    let winner: { recoveryCodes?: readonly string[] } = {};
    racing.arm('confirm', async () => {
      winner = await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, new Date(now)));
    });
    await assert.rejects(step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, new Date(now - 30 * SECOND))), (e: Error) => e instanceof TotpAlreadyEnrolled && /regenerate the recovery codes/.test(e.message));
    assert.strictEqual(winner.recoveryCodes?.length, 10);
    assert.strictEqual(await step.verifyRecovery(ALICE, winner.recoveryCodes![0]), true);
  });

  it('names its refusals with distinct errors', async () => {
    const step = await make();
    await assert.rejects(step.confirmEnrolment(ALICE, '123456'), TotpNotBegun);
    const { provisioning } = await step.beginEnrolment(ALICE);
    const right = totpFromProvisioning(provisioning, clock.now());
    await assert.rejects(step.confirmEnrolment(ALICE, right === '000000' ? '111111' : '000000'), TotpInvalidCode);
    await step.confirmEnrolment(ALICE, right);
    await assert.rejects(step.beginEnrolment(ALICE), TotpAlreadyEnrolled);
    clock.tick(30 * SECOND);
    await assert.rejects(step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now())), TotpAlreadyEnrolled);
    assert.ok(new TotpEnrolmentChanged() instanceof InvalidOperation);
    assert.ok(!(new TotpRecoveryCodesNotIssued() instanceof TotpAlreadyEnrolled), 'an enrolment that lacks its codes is not a refused one');
  });

  it('refuses to work when one of its two stores is not registered', async () => {
    // Store tests in this run import @spinajs/authn-orm, which registers both.
    DI.unregister(DbMfaStore);
    DI.unregister(DbRecoveryCodeStore);
    try {
      for (const [name, app] of [
        ['MfaSecretStore', {}],
        ['RecoveryCodeStore', { store, recoveryCodes: null }],
      ] as const) {
        const step = await totpStep(app);
        const names = (e: Error) => e instanceof InvalidOperation && e.message.includes(`no ${name} is registered`) && e.message.includes('@spinajs/authn-orm');
        await assert.rejects(step.beginEnrolment(ALICE), names);
        await assert.rejects(step.verify(ALICE, '123456'), names);
      }
      assert.strictEqual(await store.get(ALICE, 'totp'), null);
    } finally {
      DI.register(DbMfaStore).as(MfaSecretStore);
      DI.register(DbRecoveryCodeStore).as(RecoveryCodeStore);
    }
  });

  it('a child container uses a store of its own when it registers the step too', async () => {
    const parent = (await totpApp({ store })).container;
    const begin = async (own: MemoryMfaSecretStore, withStep: boolean) => {
      const child = parent.child();
      child.register(() => own).as(MfaSecretStore);
      if (withStep) child.register(TotpMfaStep).as(MfaStep);
      // As TotpService takes it from its list of steps.
      const steps = await child.resolve(Array.ofType(MfaStep));
      await steps.find((s) => s instanceof TotpMfaStep)!.beginEnrolment(ALICE);
    };
    const withStep = new MemoryMfaSecretStore();
    await begin(withStep, true);
    assert.ok(await withStep.get(ALICE, 'totp'));
    assert.strictEqual(await store.get(ALICE, 'totp'), null);

    const storeOnly = new MemoryMfaSecretStore();
    await begin(storeOnly, false);
    assert.strictEqual(await storeOnly.get(ALICE, 'totp'), null, 'the step of the parent keeps the store of the parent');
    assert.ok(await store.get(ALICE, 'totp'));
  });

  it('refuses every call without an encryption key, also one that decrypts nothing', async () => {
    await enrol(await make());
    const before = await store.get(ALICE, 'totp');
    const step = await make({ encryptionKey: { secret: null } });
    const calls: [string, () => Promise<unknown>][] = [
      ['beginEnrolment', () => step.beginEnrolment(ALICE)],
      ['confirmEnrolment', () => step.confirmEnrolment(ALICE, '123456')],
      ['enrolled', () => step.enrolled(ALICE)],
      ['enrolment', () => step.enrolment(ALICE)],
      ['verify', () => step.verify(ALICE, 'not a code')],
      ['verifyRecovery', () => step.verifyRecovery(ALICE, 'not a code')],
      ['regenerateRecoveryCodes', () => step.regenerateRecoveryCodes(ALICE)],
      ['disable', () => step.disable(ALICE)],
    ];
    for (const [name, call] of calls) {
      await assert.rejects(call, (e: Error) => e instanceof InvalidOption && e.message.includes('authn.mfa.encryptionKey.secret'), name);
    }
    assert.deepStrictEqual(await store.get(ALICE, 'totp'), before);
  });

  it('decrypts a row written under a previous key after rotation', async () => {
    const OLD = 'ff'.repeat(32);
    const provisioning = await enrol(await make({ encryptionKey: { secret: OLD } }));
    const after = await make({ encryptionKey: { secret: KEY, previous: [OLD] } });
    clock.tick(30 * SECOND);
    assert.strictEqual(await after.verify(ALICE, totpFromProvisioning(provisioning, clock.now())), true);
  });
});
