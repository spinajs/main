import 'mocha';
import assert from 'node:assert/strict';
import { META_COMMAND } from '@spinajs/cli';
import type { ICommand } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { AuthnEventListener, AuthnService, CLI_ACTOR, IdentityStore, MfaEnrolmentService, SessionIssuer } from '@spinajs/authn/contracts';
import type { IdentityRef, PrincipalRef } from '@spinajs/authn/contracts';
import { base32Decode, FakeClock, FakeIdentityStore, MemoryRecoveryCodeStore, parseOtpauth, RecordingEventListener, totpFromProvisioning } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { MemoryMfaSecretStore } from '../../src/store/index.js';
import { TotpMfaStep } from '../../src/step/index.js';
import { totpApp } from './support/totp-app.js';
import { TotpService } from '../../src/service/index.js';
import { MfaReset } from '../../src/cli/index.js';
import * as pkg from '../../src/index.js';
import { renderTemplate } from '@spinajs/log';
import { InvalidArgument } from '@spinajs/exceptions';
import { Generate2FaQrCode } from '../../src/cli/Generate2FaQrCode.js';

const text = (first: unknown, template?: string): string => (typeof first === 'string' ? first : renderTemplate(template ?? '', first as Record<string, unknown>));

type Lines = { success: string[]; info: string[]; warn: string[] };

describe('v3 cli: authn:mfa-reset', () => {
  let clock: FakeClock;
  let identities: FakeIdentityStore;
  let codes: MemoryRecoveryCodeStore;
  let step: TotpMfaStep;
  let events: RecordingEventListener;
  let app: TestApp;
  let alice: IdentityRef;

  async function command(): Promise<{ cmd: MfaReset; out: Lines }> {
    const out: Lines = { success: [], info: [], warn: [] };
    const cmd = await app.resolve(MfaReset);
    Object.defineProperty(cmd, 'Log', { value: { success: (m: unknown, t?: string) => out.success.push(text(m, t)), info: (m: unknown, t?: string) => out.info.push(text(m, t)), warn: (m: unknown, t?: string) => out.warn.push(text(m, t)) } });
    return { cmd, out };
  }

  async function enrol(): Promise<{ provisioning: string; recoveryCodes: readonly string[] }> {
    const { provisioning } = await step.beginEnrolment(alice);
    const { recoveryCodes } = await step.confirmEnrolment(alice, totpFromProvisioning(provisioning, clock.now()));
    return { provisioning, recoveryCodes: recoveryCodes ?? [] };
  }

  beforeEach(async () => {
    clock = new FakeClock(new Date('2026-10-04T10:00:00Z'));
    clock.install();
    identities = new FakeIdentityStore();
    alice = identities.add({ login: 'alice', email: 'alice@example.com' });
    codes = new MemoryRecoveryCodeStore();
    events = new RecordingEventListener();
    // No SessionIssuer and no AuthnService: a CLI process has neither.
    app = await totpApp({
      store: new MemoryMfaSecretStore(),
      recoveryCodes: codes,
      register: (c) => {
        c.register(() => identities).as(IdentityStore);
        c.register(() => events).as(AuthnEventListener);
      },
    });
    step = await app.resolve(TotpMfaStep);
  });

  afterEach(async () => {
    clock.uninstall();
    await disposeTestApps();
  });

  it('resets an enrolled account, prints the success line and records the CLI as actor', async () => {
    const { provisioning, recoveryCodes } = await enrol();
    const { cmd, out } = await command();
    await cmd.execute('alice');
    assert.deepStrictEqual(out.success, ['MFA reset for alice']);
    assert.strictEqual(await step.enrolment(alice), 'none');
    assert.deepStrictEqual(codes.hashes(alice), []);
    const [e] = events.ofType('mfa.disable');
    assert.deepStrictEqual(e.actor, CLI_ACTOR);
    assert.deepStrictEqual(e.identity, alice);
    assert.strictEqual(e.userAgent, 'spinajs-cli');

    const secret = parseOtpauth(provisioning).secret;
    const raw = base32Decode(secret);
    const needles = [secret, raw.toString('hex'), raw.toString('base64'), raw.toString('base64url'), ...recoveryCodes, ...recoveryCodes.map((c) => c.replace(/-/g, ''))];
    const text = JSON.stringify({ out, events: events.all() }).toUpperCase();
    assert.strictEqual(
      needles.find((n) => text.includes(n.toUpperCase())),
      undefined,
    );
  });

  it('finds the account by email too', async () => {
    await enrol();
    const { cmd, out } = await command();
    await cmd.execute('alice@example.com');
    assert.deepStrictEqual(out.success, ['MFA reset for alice@example.com']);
  });

  it('says so when the account has no MFA', async () => {
    const { cmd, out } = await command();
    await cmd.execute('alice');
    assert.deepStrictEqual([...out.success, ...out.info], ['No MFA enrolment for alice']);
  });

  it('an unknown login throws, echoing only the login, and changes nothing', async () => {
    await enrol();
    const { cmd, out } = await command();
    await assert.rejects(cmd.execute('mallory'), (e: Error) => e instanceof InvalidArgument && e.message.includes('mallory') && !e.message.includes(alice.id));
    assert.deepStrictEqual(out, { success: [], info: [], warn: [] });
    assert.strictEqual(await step.enrolment(alice), 'confirmed');
    assert.deepStrictEqual(events.all(), []);
  });

  it('carries the authn:mfa-reset command name', () => {
    const meta = Reflect.getMetadata(META_COMMAND, MfaReset) as ICommand;
    assert.match(meta.nameAndArgs, /^authn:mfa-reset\b/);
  });

  it('names the QR command authn:mfa-qr and keeps rbac:2fa-qr as an alias', () => {
    const meta = Reflect.getMetadata(META_COMMAND, Generate2FaQrCode) as ICommand;
    assert.match(meta.nameAndArgs, /^authn:mfa-qr\b/);
    assert.deepStrictEqual(meta.aliases, ['rbac:2fa-qr']);
  });

  it('the package no longer exports EnableUser2Fa and keeps the QR helper', () => {
    assert.strictEqual((pkg as Record<string, unknown>).EnableUser2Fa, undefined);
    assert.strictEqual(typeof pkg.Generate2FaQrCode, 'function');
    assert.strictEqual(typeof pkg.buildOtpAuthUrl, 'function');
    assert.strictEqual(typeof pkg.MfaReset, 'function');
    assert.strictEqual((pkg as Record<string, unknown>).CLI_ACTOR, undefined);
    assert.strictEqual((pkg as Record<string, unknown>).cliContext, undefined);
  });

  it('runs without a SessionIssuer, an AuthnService and an AuthnThrottle, and the owner methods name the missing one', async () => {
    for (const t of [SessionIssuer, AuthnService]) {
      assert.strictEqual(app.container.hasImplementation<unknown>(t), false, t.name);
    }
    const service = await app.resolve(TotpService);
    // Another test file may have registered a throttle in the root container.
    Object.assign(service, { Throttle: undefined });
    await enrol();
    const ctx = { now: clock.now(), purpose: 'request' } as const;
    assert.deepStrictEqual(await service.adminReset(CLI_ACTOR, alice, ctx), { reset: true });
    const session = { id: 'any', state: 'active' } as const;
    await assert.rejects(service.begin(session, ctx), /TotpService: no SessionIssuer is registered/);
    await assert.rejects(service.disable(session, '123456', ctx), /TotpService: no AuthnThrottle is registered/);
  });

  it('resets through the MfaEnrolmentService that the application registers', async () => {
    const reset: IdentityRef[] = [];
    class AppEnrolment extends TotpService {
      async adminReset(_actor: PrincipalRef, target: IdentityRef): Promise<{ reset: boolean }> {
        reset.push(target);
        return { reset: true };
      }
    }
    app.container.register(AppEnrolment).as(MfaEnrolmentService);
    const { cmd, out } = await command();
    await cmd.execute('alice');
    assert.deepStrictEqual(reset, [alice]);
    assert.deepStrictEqual(out.success, ['MFA reset for alice']);
  });
});

describe('v3 support', () => {
  abstract class Probe {}
  class ProbeImpl extends Probe {}

  afterEach(() => {
    DI.unregister(ProbeImpl);
    DI.clearCache();
  });

  it('DI.hasImplementation is false before, true while and false after a registration', () => {
    assert.strictEqual(DI.hasImplementation(Probe), false);
    DI.register(ProbeImpl).as(Probe);
    assert.strictEqual(DI.hasImplementation(Probe), true);
    DI.unregister(ProbeImpl);
    assert.strictEqual(DI.hasImplementation(Probe), false);
  });

  it('MfaReset does not resolve without a registered IdentityStore', async () => {
    assert.strictEqual(DI.hasImplementation(IdentityStore), false);
    await assert.rejects(Promise.resolve(DI.resolve(MfaReset)), /Type IdentityStore is not registered/);
  });
});
