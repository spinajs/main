import type { IdentityRef } from '@spinajs/authn/contracts';
import { AuthnMfa, AuthnRecoveryCode, identityKey } from '@spinajs/authn-orm';
import { EnrolledMfaPolicy, FakeAuthnService, FakeBackoffThrottle, FakeIdentityStore, FakeStrategy, MemoryLinkStore, MemoryPasswordCredentialStore, MemoryRecoveryCodeStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory, UnsupportedConfig, fakeSeedPort, parseOtpauth, throttleParams, totp } from '@spinajs/authn-testing';
import type { ConfigOverrides, Harness, HarnessContext, MfaStoragePort } from '@spinajs/authn-testing';
import type { TestApp } from '@spinajs/testing';
import { MemoryMfaSecretStore } from '../../src/store/index.js';
import { TotpMfaStep } from '../../src/step/index.js';
import type { TotpOptions } from '../../src/step/index.js';
import { totpApp } from './support/totp-app.js';
import type { TotpAppOptions } from './support/totp-app.js';
import { TOTP_DEFAULTS, totpOpts } from './support/totp-defaults.js';
import { sqliteTotpApp } from './support/sqlite.js';

export type StoreKind = 'memory' | 'sqlite';

const SUPPORTED = ['authn.throttle', ...Object.keys(TOTP_DEFAULTS).map((k) => `authn.mfa.totp.${k}`)];

function leafKeys(o: unknown, prefix = ''): string[] {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) {
    return [prefix];
  }
  return Object.entries(o).flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k));
}

function checkConfig(config: ConfigOverrides): void {
  const unsupported = leafKeys(config).filter((k) => k !== '' && !SUPPORTED.some((s) => k === s || k.startsWith(`${s}.`)));
  // mfa.enrol confirms with the previous time step, which only a window of 1 or more accepts.
  if (config.authn?.mfa?.totp && (config.authn.mfa.totp as Partial<TotpOptions>).window === 0) {
    unsupported.push('authn.mfa.totp.window');
  }
  if (unsupported.length > 0) {
    throw new UnsupportedConfig(unsupported);
  }
}

type Lane = (options: Pick<TotpAppOptions, 'totp' | 'identities'>) => Promise<{ readonly app: TestApp; readonly storage: MfaStoragePort }>;

const LANES: Record<StoreKind, Lane> = {
  sqlite: async (options) => ({
    app: await sqliteTotpApp(options),
    storage: {
      storedSecret: async (id) => (await AuthnMfa.query().where('identity', identityKey(id)).where('step', 'totp'))[0]?.secret_enc ?? null,
      storedRecoveryCodes: async (id) => (await AuthnRecoveryCode.query().where('identity', identityKey(id))).map((r) => r.code_hash),
    },
  }),
  memory: async (options) => {
    const store = new MemoryMfaSecretStore();
    const recoveryCodes = new MemoryRecoveryCodeStore();
    return {
      app: await totpApp({ ...options, store, recoveryCodes }),
      storage: {
        storedSecret: async (id) => (await store.get(id, 'totp'))?.secretEnc ?? null,
        storedRecoveryCodes: async (id) => recoveryCodes.hashes(id),
      },
    };
  },
};

/** The real TotpMfaStep over the kit fakes, on the memory stores or on the stores of authn-orm. */
export async function totpHarness(ctx: HarnessContext, kind: StoreKind = 'memory'): Promise<Harness> {
  checkConfig(ctx.config);
  const options = totpOpts((ctx.config.authn?.mfa?.totp ?? {}) as Partial<TotpOptions>);
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const { app, storage } = await LANES[kind]({ totp: options, identities });
  const step = await app.resolve(TotpMfaStep);
  const params = throttleParams(ctx.config);
  const throttle = new FakeBackoffThrottle(params);
  const events = new RecordingEventListener();
  const sessions = new MemorySessionIssuer();
  const service = new FakeAuthnService({
    strategies: [FakeStrategy.password({ identities, passwords })],
    throttle,
    identities,
    links: new MemoryLinkStore(),
    linking: { jit: false, byVerifiedEmail: false },
    policy: new EnrolledMfaPolicy([step]),
    steps: [step],
    sessions,
    listeners: [events],
    principals: new RecordingPrincipalFactory(),
  });

  const seeds = new Map<string, string>();
  const recovery = new Map<string, readonly string[]>();
  const seedOf = (id: IdentityRef): string => {
    const seed = seeds.get(identityKey(id));
    if (!seed) throw new Error(`totpHarness: ${identityKey(id)} is not enrolled through mfa.enrol`);
    return seed;
  };

  return {
    service,
    seed: fakeSeedPort(identities, passwords),
    sessions,
    throttle: { throttle, params },
    events,
    mfa: {
      step,
      async enrol(id) {
        const { provisioning } = await step.beginEnrolment(id);
        const { secret } = parseOtpauth(provisioning);
        // The previous time step confirms, so the current one stays free for code().
        const previous = new Date(Date.now() - options.period * 1000);
        const { recoveryCodes } = await step.confirmEnrolment(id, totp(secret, previous, options));
        seeds.set(identityKey(id), secret);
        recovery.set(identityKey(id), recoveryCodes ?? []);
      },
      code: async (id) => totp(seedOf(id), new Date(), options),
      recoveryCodes: async (id) => recovery.get(identityKey(id)) ?? [],
    },
    mfaStorage: storage,
    dispose: () => app.dispose(),
  };
}
