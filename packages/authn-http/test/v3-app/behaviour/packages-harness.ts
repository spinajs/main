import { randomBytes } from 'node:crypto';
import { ConfiguredMfaPolicy } from '@spinajs/authn';
import { DI } from '@spinajs/di';
import { AuthnEventListener, KeyRegistry, MfaPolicy, PasswordService, SecretStore, principalKey, sameRef } from '@spinajs/authn/contracts';
import type { AuthnEvent, AuthnFacts, CredentialAdminAction, IdentityRef, Principal } from '@spinajs/authn/contracts';
import { CredentialAdminRule } from '@spinajs/authn/hooks';
import type { CredentialAdminVerdict } from '@spinajs/authn/hooks';
import { ActionHook } from '@spinajs/hooks';
import { FakeImpersonationGuard, totpFromProvisioning } from '@spinajs/authn-testing';
import type { Harness, HarnessContext, HttpRoutes } from '@spinajs/authn-testing';
import type { LocalPasswordService, PasswordMail } from '@spinajs/authn-local';

import { bind } from '../app.js';
import type { AppFakes } from '../app.js';
import { STRATEGIES, harnessWith, insertUserRow, tokenDb } from './harness.js';
import type { CaseExtension, StrategyEntry } from './harness.js';

/**
 * The harness of harness.ts with the REAL strategy packages behind the routes, on the same sqlite database. Fakes
 * remain only for what users and authz own (IdentityStore, PasswordCredentialStore, PrincipalFactory, the mailer,
 * users' activation of invited identities and its credential admin rule). The route groups with and without each
 * package boot in their own processes (test/v3/route-groups-boot.test.ts).
 */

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
export const KEYS_AUDIENCE = 'https://keys.example.test';

/** The authn.strategies of every case: the password strategy of authn-local in place of the fake. */
export const PACKAGE_STRATEGIES: readonly StrategyEntry[] = [
  { name: 'local', service: 'LocalPasswordStrategy' },
  ...STRATEGIES.filter((s) => s.name !== 'local'),
  { name: 'email-code', service: 'EmailCodeStrategy' },
  { name: 'keys-challenge', service: 'KeyChallengeStrategy' },
  { name: 'keys-jws', service: 'JwsAssertionStrategy' },
];

/** The authn.mfa.policy.service of a case whose key logins must pass TOTP; no other login asks for a step. */
export const KEY_LOGIN_MFA_POLICY = 'KeyLoginMfaPolicy';

class KeyLoginMfaPolicy extends ConfiguredMfaPolicy {
  public async required(_id: IdentityRef, facts: Pick<AuthnFacts, 'method' | 'strategy'>): Promise<readonly string[]> {
    return facts.method === 'key-challenge' ? ['totp'] : [];
  }
}

async function strategyPackages() {
  const [local, keys, token, totp, orm] = await Promise.all([import('@spinajs/authn-local'), import('@spinajs/authn-keys'), import('@spinajs/authn-token'), import('@spinajs/authn-totp/service'), import('@spinajs/authn-orm')]);
  await import('@spinajs/authn-totp/db');
  return { local, keys, token, totp, orm };
}

type Packages = Awaited<ReturnType<typeof strategyPackages>>;

/** Records reset and invite mails; the secret lives nowhere else. */
class RecordingMailer {
  public readonly mails: PasswordMail[] = [];

  public async send(mail: PasswordMail): Promise<void> {
    this.mails.push(mail);
  }

  public sentTo(id: IdentityRef, purpose: PasswordMail['purpose']): number {
    return this.mails.filter((m) => sameRef(m.identity, id) && m.purpose === purpose).length;
  }

  public secretFor(id: IdentityRef, purpose: 'reset' | 'invite' | 'verify' | 'code'): string | null {
    const mail = [...this.mails].reverse().find((m) => sameRef(m.identity, id) && m.purpose === purpose);
    return mail?.secret ?? null;
  }
}

/** authn_secret as the kit's secretStorage port reads it. */
async function secretRows({ parseIdentityKey, readInstant }: Packages['orm']) {
  const rows = (await tokenDb().select().from('authn_secret').orderBy('id')) as Record<string, string | null>[];
  return rows.map((r) => ({ identity: parseIdentityKey(r.identity!), purpose: r.purpose!, hash: r.secret_hash!, expiresAt: readInstant(r.expires_at)!, usedAt: readInstant(r.used_at) ?? null }));
}

/** authn-local on argon2, with authn-orm's DbSecretStore. */
async function passwordPorts(p: Packages, fakes: AppFakes, mailer: RecordingMailer, service: LocalPasswordService): Promise<Partial<Harness>> {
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
    secretStorage: { rows: () => secretRows(p.orm) },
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
  const step = await DI.resolve(p.totp.TotpMfaStep);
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
export interface PackagesControls {
  /** The events of the packages that resolve their listeners as classes, which skips the factory behind the events port. */
  readonly recorded: AuthnEvent[];
  /** The calls of the credential admin rule. */
  readonly adminChecks: { actor: Principal; target: IdentityRef; action: CredentialAdminAction }[];
  /** What the credential admin rule answers from now on for an admin with the right, in place of the targetGuard port. */
  answerAdmins(verdict: unknown): void;
  /** Lets every owner pin a token to `profiles`; none at the start, as authn-token's default. */
  offerTokenProfiles(profiles: readonly string[]): void;
}

export type PackagesHarness = Harness & PackagesControls;

async function openCase(ctx: HarnessContext, fakes: AppFakes): Promise<CaseExtension<PackagesControls>> {
  const p = await strategyPackages();
  const mailer = new RecordingMailer();
  const recorded: AuthnEvent[] = [];
  const adminChecks: PackagesControls['adminChecks'] = [];
  const targetGuard = new FakeImpersonationGuard();
  const credentialAdmins = new Set<string>();
  let adminVerdict: { answer: unknown } | undefined;
  let tokenProfiles: readonly string[] = [];
  let passwordService: LocalPasswordService | undefined;

  /** Activates an invited identity as well, as users does. */
  class ActivatingEventListener extends AuthnEventListener {
    public async on(e: AuthnEvent): Promise<void> {
      recorded.push(e);
      if (e.type === 'invite.redeem' && e.outcome === 'success' && e.identity) fakes.identities.setStatus(e.identity, { active: true, invitePending: false });
    }
  }

  /** Stands in for users' AuthzCredentialAdminRule: `forbidden` while impersonating or without users:credentials, then the targetGuard port decides. */
  class StandInCredentialAdminRule extends CredentialAdminRule {
    public async allowed(actor: Principal, target: IdentityRef, action: CredentialAdminAction): Promise<CredentialAdminVerdict> {
      adminChecks.push({ actor, target, action });
      if (actor.authn?.impersonator !== undefined || !credentialAdmins.has(actor.id)) return { ok: false, code: 'forbidden' };
      return adminVerdict ? (adminVerdict.answer as CredentialAdminVerdict) : targetGuard.allowed(actor, target);
    }
  }

  return {
    register(c) {
      bind(c, p.local.PasswordMailer, 'RecordingPasswordMailer', () => mailer);
      bind(c, p.token.TokenProfilePolicy, 'OfferedTokenProfiles', () => ({ allowedProfiles: async () => [...tokenProfiles] }));
      c.register(KeyLoginMfaPolicy).as(MfaPolicy);
      // As classes: authn-local, authn-totp and the admin routes skip factories.
      c.register(ActivatingEventListener).as(AuthnEventListener);
      c.register(StandInCredentialAdminRule).as(ActionHook);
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
        adminChecks,
        answerAdmins(answer) {
          adminVerdict = { answer };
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

export const packagesHarness = harnessWith<PackagesControls>({
  strategies: PACKAGE_STRATEGIES,
  supportedConfig: ['authn.local.reset.revokeTokens', 'authn.local.reset.ttlSeconds', 'authn.local.invite.ttlSeconds', 'authn.mfa.totp'],
  routes: { ...PASSWORD_ROUTES, ...MFA_ROUTES, ...TOKEN_ROUTES, ...KEY_ROUTES, ...ADMIN_ROUTES },
  config: { 'authn.mfa.steps': MFA_STEPS, 'authn.mfa.encryptionKey': { secret: randomBytes(32).toString('hex') }, 'authn.keys.assertion.audience': KEYS_AUDIENCE },
  open: openCase,
});
