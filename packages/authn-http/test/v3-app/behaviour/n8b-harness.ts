import { randomBytes } from 'node:crypto';
import { ConfiguredMfaPolicy } from '@spinajs/authn';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { AuthnEventListener, KeyRegistry, MfaPolicy, MfaStep, PasswordService, SecretStore, principalKey } from '@spinajs/authn/contracts';
import type { AuthnEvent, AuthnFacts, CredentialAdminAction, IdentityRef, Principal } from '@spinajs/authn/contracts';
import { CredentialAdminRule } from '@spinajs/authn/hooks';
import type { CredentialAdminVerdict } from '@spinajs/authn/hooks';
import { ActionHook } from '@spinajs/hooks';
import { FakeImpersonationGuard, MemorySecretStore, totpFromProvisioning } from '@spinajs/authn-testing';
import type { Harness, HarnessContext, HttpRoutes } from '@spinajs/authn-testing';
import type { LocalPasswordService, PasswordMail } from '@spinajs/authn-local';
import type { DbMfaStore } from '@spinajs/authn-orm';
import type { TotpService } from '@spinajs/authn-totp/service';

import { bind } from '../app.js';
import type { AppFakes } from '../app.js';
import { STRATEGIES, harnessWith, insertUserRow, tokenDb } from './harness.js';
import type { CaseExtension, StrategyEntry } from './harness.js';

/**
 * The harness of harness.ts with the REAL strategy packages behind the 3.0 routes, on the same sqlite database. Fakes
 * remain only for what users and authz own (IdentityStore, PasswordCredentialStore, PrincipalFactory, the mailer,
 * users' activation of invited identities and its credential admin rule). The route groups with and without each
 * package boot in their own processes (test/v3/route-groups-boot.test.ts).
 */

// The roots of authn-orm and authn-totp register authn-orm's throttle over the app's: their files are loaded one by one.
const fileOf =
  (lib: URL) =>
  async <T>(file: string): Promise<T> =>
    (await import(new URL(file, lib).href)) as T;
const ormFile = fileOf(new URL('../../../../authn-orm/lib/', import.meta.url));
const totpFile = fileOf(new URL('../../../../authn-totp/lib/', import.meta.url));
// The URL harness.ts loads it from, so TokenProfilePolicy is the base that DbTokenService injects.
const tokenFile = fileOf(new URL('../../../../authn-token/lib/', import.meta.url));

export const PASSWORD_ROUTES: Partial<HttpRoutes> = {
  passwordResetRequest: (login) => ({ method: 'POST', path: '/auth/password/reset-request', body: { login } }),
  passwordReset: (login, secret, newPassword) => ({ method: 'POST', path: '/auth/password/reset', body: { login, secret, password: newPassword } }),
  passwordChange: (oldPassword, newPassword) => ({ method: 'PATCH', path: '/user/password', body: { oldPassword, password: newPassword } }),
};

export const MFA_ROUTES: Partial<HttpRoutes> = {
  mfaEnrol: () => ({ method: 'POST', path: '/user/mfa' }),
  mfaConfirm: (code) => ({ method: 'POST', path: '/user/mfa/confirm', body: { code } }),
  mfaDisable: (code) => ({ method: 'POST', path: '/user/mfa/disable', body: { code } }),
};

const TOKEN_ROUTES: Partial<HttpRoutes> = {
  tokenCreate: (o) => ({ method: 'POST', path: '/user/tokens', body: { name: o.name, expiresAt: o.expiresAt.toISOString(), ...(o.reauthPassword !== undefined ? { reauthPassword: o.reauthPassword } : {}) } }),
  tokenList: () => ({ method: 'GET', path: '/user/tokens' }),
};

const KEY_ROUTES: Partial<HttpRoutes> = {
  keyChallenge: (req) => ({ method: 'POST', path: '/auth/keys/challenge', body: req.purpose === 'login' ? { purpose: 'login', kid: req.kid } : { purpose: 'register' } }),
  keyLogin: (c) => ({ method: 'POST', path: '/auth/keys/login', body: { keyId: c.keyId, challengeId: c.challengeId, signature: c.signature } }),
};

const adminPath = (target: IdentityRef, action: string): string => `/authn/admin/users/${encodeURIComponent(target.id)}/${action}`;

export const ADMIN_ROUTES: Partial<HttpRoutes> = {
  adminPasswordReset: (target) => ({ method: 'POST', path: adminPath(target, 'password-reset') }),
  adminMfaReset: (target) => ({ method: 'POST', path: adminPath(target, 'mfa-reset') }),
  adminSessionsRevoke: (target) => ({ method: 'DELETE', path: adminPath(target, 'sessions') }),
  adminTokensRevoke: (target) => ({ method: 'DELETE', path: adminPath(target, 'tokens') }),
};

export const MFA_STEPS = [{ name: 'totp', service: 'TotpMfaStep' }];

/** The audience clients put in challenge signatures and assertions (authn.keys.assertion.audience). */
export const KEYS_AUDIENCE = 'https://n8b-lane.example.test';

/** The authn.strategies of every case: the password strategy of authn-local in place of the fake. */
export const N8B_STRATEGIES: readonly StrategyEntry[] = [
  { name: 'local', service: 'LocalPasswordStrategy' },
  ...STRATEGIES.filter((s) => s.name !== 'local'),
  { name: 'email-code', service: 'EmailCodeStrategy' },
  { name: 'keys-challenge', service: 'KeyChallengeStrategy' },
  { name: 'keys-jws', service: 'JwsAssertionStrategy' },
];

/** The authn.mfa.policy.service of a case whose key logins must pass TOTP; no other login asks for a step. */
export const KEY_LOGIN_MFA_POLICY = 'N8bKeyLoginMfaPolicy';

class N8bKeyLoginMfaPolicy extends ConfiguredMfaPolicy {
  public async required(_id: IdentityRef, facts: Pick<AuthnFacts, 'method' | 'strategy'>): Promise<readonly string[]> {
    return facts.method === 'key-challenge' ? ['totp'] : [];
  }
}

type TotpStepLike = MfaStep & { regenerateRecoveryCodes(id: IdentityRef): Promise<readonly string[]> };

async function strategyPackages() {
  const local = await import('@spinajs/authn-local');
  await ormFile('migrations/AuthnInitial_2026_10_02_00_00_00.js');
  await ormFile('secrets/db-secret-store.js');
  const { readInstant } = await ormFile<{ readInstant(v: string | null | undefined): Date | undefined }>('models/time.js');
  const totp = await import('@spinajs/authn-totp/service');
  const { TotpMfaStep } = await totpFile<{ TotpMfaStep: Class<TotpStepLike> }>('step/totp-step.js');
  const { MfaSecretStore } = await totpFile<{ MfaSecretStore: abstract new (...args: never[]) => unknown }>('store/store.js');
  const { DbMfaStore: MfaRows } = await ormFile<{ DbMfaStore: new () => DbMfaStore }>('mfa/db-mfa-store.js');
  // As the authn-orm root would: the policy's MfaEnrolments source over authn_mfa, through DI's DbMfaStore.
  await ormFile('mfa/db-mfa-enrolments.js');
  // The marks of authn-local's EmailCodeMfaStep, beside the TOTP rows.
  await ormFile('mfa/db-mfa-enrolment-marks.js');
  // A second copy of the module graph would register a second TotpMfaStep beside the subpath's.
  if (!(DI.getRegisteredTypes(MfaStep as unknown as Class<unknown>) ?? []).includes(TotpMfaStep)) throw new Error('authn-totp is loaded twice: the step loaded by file is not the one the subpath registered');
  const { TokenProfilePolicy } = await tokenFile<{ TokenProfilePolicy: abstract new () => unknown }>('service/index.js');
  const keys = await import('@spinajs/authn-keys');
  // JwsAssertionStrategy claims its jtis in the NonceStore, which only authn-orm registers; its root is not loaded here.
  await ormFile('nonces/nonce-store.js');
  return { local, readInstant, TotpService: totp.TotpService as new (...args: never[]) => TotpService, TotpMfaStep, MfaSecretStore, MfaRows, TokenProfilePolicy, keys };
}

type Packages = Awaited<ReturnType<typeof strategyPackages>>;

/** Records reset and invite mails; the secret lives nowhere else (SR-09). */
class LaneMailer {
  public readonly mails: PasswordMail[] = [];

  public async send(mail: PasswordMail): Promise<void> {
    this.mails.push(mail);
  }

  public sentTo(id: IdentityRef, purpose: PasswordMail['purpose']): number {
    return this.mails.filter((m) => m.identity.type === id.type && m.identity.id === id.id && m.purpose === purpose).length;
  }

  public secretFor(id: IdentityRef, purpose: 'reset' | 'invite' | 'verify' | 'code'): string | null {
    const mail = [...this.mails].reverse().find((m) => m.identity.type === id.type && m.identity.id === id.id && m.purpose === purpose);
    return mail?.secret ?? null;
  }
}

/** authn-totp's MfaSecretStore contract over authn-orm's DbMfaStore, as authn-totp's DbMfaSecretStore implements it. */
function laneMfaStore(db: DbMfaStore, isDown: () => boolean): unknown {
  const guarded = <T>(work: () => Promise<T>): Promise<T> => (isDown() ? Promise.reject(new Error('the lane MFA store is down')) : work());
  return {
    get: async (id: IdentityRef, step: string) => {
      const row = await db.get(id, step);
      return row && Object.freeze({ ...row });
    },
    put: (id: IdentityRef, step: string, secretEnc: string, keyId: string) => db.putPending(id, step, secretEnc, keyId),
    confirm: (id: IdentityRef, step: string, at: Date | undefined, expected: string | undefined) => {
      if (expected === undefined) return Promise.reject(new Error('the lane MFA store confirms a known cipher text only'));
      return db.confirm(id, step, at, expected);
    },
    acceptStep: (id: IdentityRef, step: string, timeStep: number) => guarded(() => db.acceptStep(id, step, timeStep)),
    remove: (id: IdentityRef, step: string) => db.remove(id, step),
    replaceRecoveryCodes: (id: IdentityRef, raw: readonly string[]) => db.replaceRecoveryCodes(id, raw),
    redeemRecoveryCode: (id: IdentityRef, raw: string) => guarded(() => db.redeemRecoveryCode(id, raw)),
    countRecoveryCodes: (id: IdentityRef) => db.countRecoveryCodes(id),
    removeRecoveryCodes: (id: IdentityRef) => db.removeRecoveryCodes(id),
  };
}

/** authn_secret as the kit's secretStorage port reads it; its identity column is `<type>:<id>`, the id may hold more colons. */
async function secretRows(p: Packages) {
  const rows = (await tokenDb().select().from('authn_secret').orderBy('id')) as Record<string, string | null>[];
  return rows.map((r) => {
    const at = r.identity!.indexOf(':');
    return { identity: { type: r.identity!.slice(0, at), id: r.identity!.slice(at + 1) }, purpose: r.purpose!, hash: r.secret_hash!, expiresAt: p.readInstant(r.expires_at)!, usedAt: p.readInstant(r.used_at) ?? null };
  });
}

/** authn-local on argon2, with authn-orm's DbSecretStore. */
async function passwordPorts(p: Packages, fakes: AppFakes, mailer: LaneMailer, service: LocalPasswordService): Promise<Partial<Harness>> {
  const hasher = await DI.resolve(p.local.PasswordHasher);
  return {
    seed: {
      async user(spec) {
        const ref = fakes.identities.add({ login: spec.login, email: spec.email ?? spec.login, status: spec.status });
        if (spec.password !== undefined) await fakes.passwords.set(ref, await hasher.hash(spec.password));
        await insertUserRow(ref.id);
        return ref;
      },
      setStatus: async (id, status) => fakes.identities.setStatus(id, status),
    },
    // It counts the fake strategies only; none of them takes passwords here.
    spy: undefined,
    password: service,
    passwordStore: fakes.passwords,
    secrets: await DI.resolve(SecretStore),
    secretStorage: { rows: () => secretRows(p) },
    outbox: {
      async secretFor(id, purpose) {
        await service.drain();
        return mailer.secretFor(id, purpose);
      },
      async sent(id, purpose) {
        await service.drain();
        return mailer.sentTo(id, purpose);
      },
    },
  };
}

/** The real TotpMfaStep as the `totp` step, on authn_mfa in sqlite. */
async function mfaPort(p: Packages): Promise<Harness['mfa']> {
  const step = await DI.resolve(p.TotpMfaStep);
  const enrolled = new Map<string, { provisioning: string; recoveryCodes: readonly string[] }>();
  return {
    step,
    async enrol(id) {
      const { provisioning } = await step.beginEnrolment(id);
      // The previous time step confirms, so the current one stays free for code().
      const { recoveryCodes } = await step.confirmEnrolment(id, totpFromProvisioning(provisioning, new Date(Date.now() - 30_000)));
      enrolled.set(principalKey(id), { provisioning, recoveryCodes: recoveryCodes ?? [] });
    },
    async code(id) {
      const mine = enrolled.get(principalKey(id));
      if (!mine) throw new Error(`${id.id} is not enrolled through mfa.enrol`);
      return totpFromProvisioning(mine.provisioning, new Date());
    },
    recoveryCodes: async (id) => enrolled.get(principalKey(id))?.recoveryCodes ?? [],
  };
}

/** What the suites read and steer of a case, beside the kit's ports. */
export interface LaneControls {
  /** The events of the packages that resolve their listeners as classes, which skips the factory behind the events port. */
  readonly recorded: AuthnEvent[];
  readonly TotpService: new (...args: never[]) => TotpService;
  /** The calls of the credential admin rule. */
  readonly adminChecks: { actor: Principal; target: IdentityRef; action: CredentialAdminAction }[];
  /** The code checks of the TOTP store throw from now on, as with a broken database. */
  failMfaStore(): void;
  /** Lets every owner pin a token to `profiles`; none at the start, as authn-token's default. */
  offerTokenProfiles(profiles: readonly string[]): void;
}

export type LaneHarness = Harness & LaneControls;

async function openCase(ctx: HarnessContext, fakes: AppFakes): Promise<CaseExtension<LaneControls>> {
  const p = await strategyPackages();
  const mailer = new LaneMailer();
  const recorded: AuthnEvent[] = [];
  const adminChecks: LaneControls['adminChecks'] = [];
  const targetGuard = new FakeImpersonationGuard();
  const credentialAdmins = new Set<string>();
  let tokenProfiles: readonly string[] = [];
  let mfaStoreDown = false;
  let passwordService: LocalPasswordService | undefined;

  /** Activates an invited identity as well, as users does. */
  class LaneEventListener extends AuthnEventListener {
    public async on(e: AuthnEvent): Promise<void> {
      recorded.push(e);
      if (e.type === 'invite.redeem' && e.outcome === 'success' && e.identity) fakes.identities.setStatus(e.identity, { active: true, invitePending: false });
    }
  }

  /** Stands in for users' AuthzCredentialAdminRule: `forbidden` while impersonating or without users:credentials, then the targetGuard port decides. */
  class LaneCredentialAdminRule extends CredentialAdminRule {
    public async allowed(actor: Principal, target: IdentityRef, action: CredentialAdminAction): Promise<CredentialAdminVerdict> {
      adminChecks.push({ actor, target, action });
      if (actor.authn?.impersonator !== undefined || !credentialAdmins.has(actor.id)) return { ok: false, code: 'forbidden' };
      return targetGuard.allowed(actor, target);
    }
  }

  return {
    register(c) {
      bind(c, p.local.PasswordMailer, 'N8bPasswordMailer', () => mailer);
      // authn_secret holds one row per secret value (index authn_secret_hash); the tickets of a mailed code (A36) share one.
      if (ctx.rule === 'A36') c.register(MemorySecretStore).as(SecretStore);
      bind(c, p.MfaSecretStore, 'N8bMfaSecretStore', () => laneMfaStore(new p.MfaRows(), () => mfaStoreDown));
      bind(c, p.TokenProfilePolicy, 'N8bTokenProfiles', () => ({ allowedProfiles: async () => [...tokenProfiles] }));
      c.register(N8bKeyLoginMfaPolicy).as(MfaPolicy);
      // As classes: authn-local, authn-totp and the admin routes skip factories.
      c.register(LaneEventListener).as(AuthnEventListener);
      c.register(LaneCredentialAdminRule).as(ActionHook);
    },

    async ports() {
      passwordService = (await DI.resolve(PasswordService)) as LocalPasswordService;
      const password = await passwordPorts(p, fakes, mailer, passwordService);
      let admins = 0;
      return {
        ...password,
        mfa: await mfaPort(p),
        keys: await DI.resolve(KeyRegistry),
        keyProofs: { sign: async (challenge, purpose, key) => p.keys.signChallenge(challenge, purpose, KEYS_AUDIENCE, key.privateKey, key.alg) },
        assertion: { audience: KEYS_AUDIENCE, issuerOf: p.keys.assertionIssuer },
        // Only for A25, so the event counts of the other rules stay as claimed.
        ...(ctx.rule === 'A25' ? { events: { all: () => [...recorded], clear: () => void (recorded.length = 0) } } : {}),
        targetGuard,
        actors: {
          async admin({ credentialsRight }) {
            admins++;
            const login = `lane-admin-${admins}@example.test`;
            const secret = `Lane-Admin-Pass-${admins}`;
            const ref = await password.seed!.user({ login, password: secret });
            if (credentialsRight) credentialAdmins.add(ref.id);
            return { ref, login, password: secret };
          },
        },
        recorded,
        TotpService: p.TotpService,
        adminChecks,
        failMfaStore() {
          mfaStoreDown = true;
        },
        offerTokenProfiles(profiles) {
          tokenProfiles = profiles;
        },
      };
    },

    async close() {
      await passwordService?.drain();
    },
  };
}

export const n8bHarness = harnessWith<LaneControls>({
  strategies: N8B_STRATEGIES,
  supportedConfig: ['authn.local.reset.revokeTokens', 'authn.local.reset.ttlSeconds', 'authn.local.invite.ttlSeconds', 'authn.mfa.totp'],
  routes: { ...PASSWORD_ROUTES, ...MFA_ROUTES, ...TOKEN_ROUTES, ...KEY_ROUTES, ...ADMIN_ROUTES },
  config: { 'authn.mfa.steps': MFA_STEPS, 'authn.mfa.encryptionKey': { secret: randomBytes(32).toString('hex') }, 'authn.keys.assertion.audience': KEYS_AUDIENCE },
  open: openCase,
});
