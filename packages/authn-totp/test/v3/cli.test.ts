import 'mocha';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Cli, CLI_ARGV_PROVIDER } from '@spinajs/cli';
import { AuthnEventListener, AuthnService, CLI_ACTOR, IdentityStore, MfaEnrolmentService, SessionIssuer } from '@spinajs/authn/contracts';
import type { IdentityRef, PrincipalRef } from '@spinajs/authn/contracts';
import { FakeClock, FakeIdentityStore, MemoryRecoveryCodeStore, parseOtpauth, RecordingEventListener, totpFromProvisioning } from '@spinajs/authn-testing';
import { InvalidArgument } from '@spinajs/exceptions';
import { LogLevel } from '@spinajs/log';
import type { MemoryTarget } from '@spinajs/log';
import { disposeTestApps } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { base32Decode } from '@spinajs/util/crypto';
import { MemoryMfaSecretStore } from '../../src/store/index.js';
import { TotpMfaStep } from '../../src/step/index.js';
import { totpApp, withoutLoginService } from './support/totp-app.js';
import { TotpService } from '../../src/service/index.js';

const COMMANDS = fileURLToPath(new URL('../../src/cli', import.meta.url));

describe('v3 cli', function () {
  this.timeout(30000);
  withoutLoginService();

  let clock: FakeClock;
  let codes: MemoryRecoveryCodeStore;
  let events: RecordingEventListener;
  let app: TestApp;

  /** Cli and `@Logger` work with the root container, so this is a root app. It has no SessionIssuer and no AuthnService, as a CLI process. */
  async function boot(identities?: IdentityStore): Promise<void> {
    app = await totpApp({
      scope: 'root',
      store: new MemoryMfaSecretStore(),
      recoveryCodes: codes,
      identities,
      totp: { issuer: 'Acme' },
      config: {
        logger: { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: '*', level: 'trace', target: 'Memory' }] },
        system: { dirs: { cli: [COMMANDS] } },
      },
      register: (c) => {
        c.register(() => events).as(AuthnEventListener);
      },
    });
  }

  /** Runs one command line as `spinajs` does; an app runs one. */
  async function run(...args: string[]): Promise<void> {
    app.container.register(() => ['node', 'spinajs', ...args]).asToken(CLI_ARGV_PROVIDER);
    await app.resolve(Cli);
  }

  const logged = () => app.container.get<MemoryTarget>('MemoryTarget')!.getRecords();
  const lines = () =>
    logged()
      .filter((e) => e.Variables.logger === 'authn-totp')
      .map((e) => [e.Level, e.Variables.message]);

  beforeEach(() => {
    clock = new FakeClock(new Date('2026-10-04T10:00:00Z'));
    clock.install();
    codes = new MemoryRecoveryCodeStore();
    events = new RecordingEventListener();
  });

  afterEach(async () => {
    clock.uninstall();
    await disposeTestApps();
  });

  describe('authn:mfa-reset', () => {
    let step: TotpMfaStep;
    let alice: IdentityRef;

    async function enrol(): Promise<{ provisioning: string; recoveryCodes: readonly string[] }> {
      const { provisioning } = await step.beginEnrolment(alice);
      const { recoveryCodes } = await step.confirmEnrolment(alice, totpFromProvisioning(provisioning, clock.now()));
      return { provisioning, recoveryCodes: recoveryCodes ?? [] };
    }

    beforeEach(async () => {
      const identities = new FakeIdentityStore();
      alice = identities.add({ login: 'alice', email: 'alice@example.com' });
      await boot(identities);
      step = await app.resolve(TotpMfaStep);
    });

    it('resets an enrolled account, logs the success and records the CLI as actor', async () => {
      const { provisioning, recoveryCodes } = await enrol();
      await run('authn:mfa-reset', 'alice');
      assert.deepStrictEqual(lines(), [[LogLevel.Success, 'MFA reset for alice']]);
      assert.strictEqual(await step.enrolment(alice), 'none');
      assert.deepStrictEqual(codes.hashes(alice), []);
      const [e] = events.ofType('mfa.disable');
      assert.deepStrictEqual(e.actor, CLI_ACTOR);
      assert.deepStrictEqual(e.identity, alice);
      assert.strictEqual(e.userAgent, 'spinajs-cli');

      const secret = parseOtpauth(provisioning).secret;
      const raw = base32Decode(secret);
      assert.ok(raw, 'the secret is base32');
      const needles = [secret, raw.toString('hex'), raw.toString('base64'), raw.toString('base64url'), ...recoveryCodes, ...recoveryCodes.map((c) => c.replace(/-/g, ''))];
      const text = JSON.stringify({ log: logged(), events: events.all() }).toUpperCase();
      assert.strictEqual(
        needles.find((n) => text.includes(n.toUpperCase())),
        undefined,
      );
    });

    it('finds the account by email too', async () => {
      await enrol();
      await run('authn:mfa-reset', 'alice@example.com');
      assert.deepStrictEqual(lines(), [[LogLevel.Success, 'MFA reset for alice@example.com']]);
      assert.strictEqual(await step.enrolment(alice), 'none');
    });

    it('says so when the account has no MFA', async () => {
      await run('authn:mfa-reset', 'alice');
      assert.deepStrictEqual(lines(), [[LogLevel.Success, 'No MFA enrolment for alice']]);
    });

    it('an unknown login throws, echoing only the login, and changes nothing', async () => {
      await enrol();
      await assert.rejects(run('authn:mfa-reset', 'mallory'), (e: Error) => e instanceof InvalidArgument && e.message.includes('mallory') && !e.message.includes(alice.id));
      assert.deepStrictEqual(lines(), []);
      assert.strictEqual(await step.enrolment(alice), 'confirmed');
      assert.deepStrictEqual(events.all(), []);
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
      await run('authn:mfa-reset', 'alice');
      assert.deepStrictEqual(reset, [alice]);
      assert.deepStrictEqual(lines(), [[LogLevel.Success, 'MFA reset for alice']]);
    });
  });

  it('authn:mfa-reset does not start without an IdentityStore', async () => {
    await boot();
    await assert.rejects(run('authn:mfa-reset', 'alice'), /Type IdentityStore is not registered/);
  });

  describe('authn:mfa-qr', () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'spinajs-authn-totp-qr-'));
    });

    afterEach(() => {
      mock.restoreAll();
      rmSync(dir, { recursive: true, force: true });
    });

    for (const name of ['authn:mfa-qr', 'rbac:2fa-qr']) {
      it(`${name} prints the address with the configured issuer and writes the picture`, async () => {
        await boot();
        const print = mock.method(console, 'log', () => undefined);
        const file = join(dir, 'qr.png');
        await run(name, 'JBSWY3DPEHPK3PXP', '--label', 'alice', '--output', file);
        assert.strictEqual(print.mock.calls.at(-1)?.arguments[0], 'otpauth://totp/Acme:alice?issuer=Acme&secret=JBSWY3DPEHPK3PXP&algorithm=SHA1&digits=6&period=30');
        assert.ok(existsSync(file));
        assert.deepStrictEqual(lines(), [[LogLevel.Success, `QR code written to ${file}`]]);
      });
    }
  });
});
