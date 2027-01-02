import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { IdentityStatusCheck } from '@spinajs/authn';
import { AuthnAudit } from '@spinajs/authn/audit';
import { ActionHook, DefaultHooks, Hooks } from '@spinajs/hooks';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA } from '../src/schema.js';
import { Autoinject } from '@spinajs/di';
import { AddressVerificationService, AuthenticationStrategy, AuthnEventListener, AuthnThrottle, EmailCodeService, IdentityAddressVerifier, IdentityStore, MfaEnrolmentMarks, MfaStep, PasswordCredentialStore, PasswordResetService, PasswordService, SecretStore, SessionIssuer, TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, PrincipalRef, TokenCreateOptions, TokenCreateResult, TokenRecord, TokenRotateResult, TokenUpdateResult, TokenValidation } from '@spinajs/authn/contracts';
import {
  EnrolledMfaPolicy,
  FakeAuthnService,
  FakeBackoffThrottle,
  FakeIdentityRegistrar,
  FakeIdentityStore,
  MemoryLinkStore,
  MemoryMfaEnrolmentMarks,
  MemoryPasswordCredentialStore,
  MemorySecretStore,
  MemorySessionIssuer,
  RecordingEventListener,
  RecordingPrincipalFactory,
  ScriptedActionHook,
  UnsupportedConfig,
  throttleParams,
} from '@spinajs/authn-testing';
import type { ConfigOverrides, Harness, HarnessContext, StrategySubject, ThrottleParams } from '@spinajs/authn-testing';

import { LocalAddressVerificationService } from '../src/address-verification.js';
import packageConfig from '../src/config/authn-local.js';
import { EmailCodes } from '../src/email-code/codes.js';
import { LocalEmailCodeService } from '../src/email-code/service.js';
import { EmailCodeMfaStep } from '../src/email-code/step.js';
import { EmailCodeStrategy } from '../src/email-code/strategy.js';
import { Argon2PasswordHasher, PasswordHasher } from '../src/hasher.js';
import { PasswordMail, PasswordMailer } from '../src/mailer.js';
import type { AuthnMailPurpose } from '../src/mail/contracts.js';
import { AuthnMailDelivery } from '../src/mail/delivery.js';
import { InlineAuthnMailDispatcher } from '../src/mail/inline.js';
import { AuthnMailRequests } from '../src/mail/requests.js';
import { LocalPasswordPolicy, PasswordBlocklist } from '../src/policy.js';
import { LocalPasswordResetService } from '../src/password-reset.js';
import { CredentialRevocation } from '../src/revocation.js';
import { LocalPasswordService } from '../src/service.js';
import { LocalPasswordStrategy } from '../src/strategy.js';

/** The ConfigOverrides keys this harness applies; any other key makes a case pending (or fail when claimed). */
const SUPPORTED = [
  'authn.local.hasher.maxConcurrent',
  'authn.local.hasher.maxQueue',
  'authn.local.pepper.secret',
  'authn.local.pepper.version',
  'authn.local.policy.minLength',
  'authn.local.policy.maxLength',
  'authn.local.policy.rule',
  'authn.local.policy.blocklist',
  'authn.local.reset.ttlSeconds',
  'authn.local.reset.revokeTokens',
  'authn.local.invite.ttlSeconds',
  'authn.local.verify.ttlSeconds',
  'authn.local.emailCode.ttlSeconds',
  'authn.login.requireVerifiedAddress',
  'authn.throttle',
];

function leafKeys(o: unknown, prefix = ''): string[] {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) {
    return [prefix];
  }
  return Object.entries(o).flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k));
}

function checkSupported(config: ConfigOverrides): void {
  const unsupported = leafKeys(config).filter((k) => k !== '' && !SUPPORTED.some((s) => k === s || k.startsWith(`${s}.`)));
  if (unsupported.length > 0) {
    throw new UnsupportedConfig(unsupported);
  }
}

/** What the per-case DI types read; set before the container builds them. */
interface CaseState {
  values: Record<string, unknown>;
  params: ThrottleParams;
  blocklist: readonly string[];
  requireVerifiedAddress: boolean;
}

let current: CaseState = { values: {}, params: throttleParams({}), blocklist: [], requireVerifiedAddress: false };

const BLACK_HOLE_LOGGER = {
  targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
  rules: [{ name: '*', level: 'trace', target: 'Empty' }],
};

type SchemaNode = { default?: unknown; properties?: Record<string, SchemaNode> };

/** What the schema would fill for this node: the defaults of its members over its own default. */
function schemaDefaults(node: SchemaNode | undefined): unknown {
  if (!node) return undefined;
  if (!node.properties || node.default === undefined) return node.default;
  const out: Record<string, unknown> = { ...((node.default as object | undefined) ?? {}) };
  for (const [key, member] of Object.entries(node.properties)) {
    const value = schemaDefaults(member);
    if (value !== undefined && !(key in out)) out[key] = value;
  }
  return out;
}

function withDefaults(value: unknown, defaults: unknown): unknown {
  const plain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!plain(value) || !plain(defaults)) return value === undefined ? defaults : value;
  const out: Record<string, unknown> = { ...defaults };
  for (const [key, v] of Object.entries(value)) out[key] = withDefaults(v, defaults[key]);
  return out;
}

/** The harness reads no schema through a Configuration, so it fills the schema defaults itself. */
function schemaDefaultAt(parts: string[]): unknown {
  const local = parts[0] === 'authn' && parts[1] === 'local';
  let node = local ? (AUTHN_LOCAL_CONFIGURATION_SCHEMA as SchemaNode) : parts[0] === 'authn' ? (AUTHN_CONFIGURATION_SCHEMA as SchemaNode) : undefined;
  for (const part of parts.slice(local ? 2 : 1)) node = node?.properties?.[part];
  return schemaDefaults(node);
}

/** The case's values over this package's own `authn` config, then the schema defaults, without merging every installed package's config. */
class HarnessConfiguration extends Configuration {
  public get RootConfig() {
    return { ...current.values, onConfigLoad: () => undefined };
  }
  public get<T>(path: string[] | string, defaultValue?: T): T {
    const parts = Array.isArray(path) ? path : path.split('.');
    let node: unknown = current.values;
    for (const p of parts) {
      if (node === null || typeof node !== 'object' || !(p in node)) {
        node = undefined;
        break;
      }
      node = (node as Record<string, unknown>)[p];
    }
    const filled = withDefaults(node, schemaDefaultAt(parts));
    return filled === undefined ? (defaultValue as T) : (filled as T);
  }
  public set(): void {}
  public merge(): void {}
  public async mergeSource(): Promise<void> {}
  public async load(): Promise<void> {}
  protected onLoad(): unknown {
    return {};
  }
}

class HarnessIdentityStore extends FakeIdentityStore {}
/** The A38 hook: registered on every action while the A38 suite runs, so the service's DefaultHooks finds it at boot. */
class HarnessHook extends ScriptedActionHook {}
class HarnessPasswordStore extends MemoryPasswordCredentialStore {}
class HarnessSessionIssuer extends MemorySessionIssuer {}
class HarnessSecretStore extends MemorySecretStore {}
class HarnessSink extends RecordingEventListener {}
class HarnessSecondSink extends RecordingEventListener {}

class HarnessThrottle extends FakeBackoffThrottle {
  constructor() {
    super(current.params);
  }
}

/** `authn.local.policy.blocklist` in the kit is a list of strings; the policy takes the name of a PasswordBlocklist. */
class HarnessBlocklist extends PasswordBlocklist {
  private readonly list = new Set(current.blocklist);
  public async isBlocked(password: string): Promise<boolean> {
    return this.list.has(password);
  }
}

class HarnessMailer extends PasswordMailer {
  public readonly mails: PasswordMail[] = [];
  public async send(mail: PasswordMail): Promise<void> {
    this.mails.push(mail);
  }
  public sentTo(id: IdentityRef, purpose: AuthnMailPurpose): number {
    return this.mails.filter((x) => x.identity.type === id.type && x.identity.id === id.id && x.purpose === purpose).length;
  }
  public secretFor(id: IdentityRef, purpose: 'reset' | 'invite' | 'verify' | 'code'): string | null {
    const m = [...this.mails].reverse().find((x) => x.identity.type === id.type && x.identity.id === id.id && x.purpose === purpose);
    return m ? m.secret : null;
  }
}

/** What @spinajs/users does with a redeemed verify secret, over the harness identities. */
class HarnessAddressVerifier extends IdentityAddressVerifier {
  @Autoinject(IdentityStore)
  protected Identities: HarnessIdentityStore;

  public async markVerified(id: IdentityRef): Promise<void> {
    this.Identities.setStatus(id, { addressVerified: true });
  }
}

interface StoredToken {
  readonly hash: string;
  readonly record: TokenRecord;
  revoked: boolean;
}

const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');
const sameRef = (a: IdentityRef, b: IdentityRef) => a.type === b.type && a.id === b.id;

/** Test-only TokenService: stores SHA-256 only; validate checks revocation and expiry against ctx.now. */
class HarnessTokenService extends TokenService {
  private readonly tokens: StoredToken[] = [];

  public async create(owner: IdentityRef, opts: TokenCreateOptions, ctx: AuthnContext): Promise<TokenCreateResult> {
    if ((opts.kind === 'agent') !== (opts.scope?.agent === true)) {
      return { ok: false, code: 'invalid_scope' };
    }
    if (opts.expiresAt.getTime() <= ctx.now.getTime()) {
      return { ok: false, code: 'invalid_expiry' };
    }
    const plaintext = `kit_${randomBytes(32).toString('base64url')}`;
    const record: TokenRecord = {
      id: randomUUID(),
      owner,
      name: opts.name,
      kind: opts.kind,
      ...(opts.scope ? { scope: opts.scope } : {}),
      createdAt: ctx.now,
      expiresAt: opts.expiresAt,
    };
    this.tokens.push({ hash: sha256hex(plaintext), record, revoked: false });
    return { ok: true, plaintext, record };
  }

  public async list(owner: IdentityRef): Promise<readonly TokenRecord[]> {
    return this.tokens.filter((t) => !t.revoked && sameRef(t.record.owner, owner)).map((t) => t.record);
  }

  public async rotate(): Promise<TokenRotateResult> {
    throw new Error('HarnessTokenService.rotate is not used');
  }

  public async update(): Promise<TokenUpdateResult> {
    throw new Error('HarnessTokenService.update is not used');
  }

  public async revokeByPlaintext(): Promise<boolean> {
    throw new Error('HarnessTokenService.revokeByPlaintext is not used');
  }

  public async revoke(owner: IdentityRef, id: string): Promise<boolean> {
    const t = this.tokens.find((x) => !x.revoked && x.record.id === id && sameRef(x.record.owner, owner));
    if (t) {
      t.revoked = true;
    }
    return t !== undefined;
  }

  public async revokeAllFor(owner: IdentityRef, _ctx: AuthnContext, _opts?: { readonly actor?: PrincipalRef }): Promise<number> {
    let n = 0;
    for (const t of this.tokens) {
      if (!t.revoked && sameRef(t.record.owner, owner)) {
        t.revoked = true;
        n++;
      }
    }
    return n;
  }

  public async validate(raw: string, ctx: AuthnContext): Promise<TokenValidation> {
    const t = this.tokens.find((x) => x.hash === sha256hex(raw));
    if (!t) {
      return { ok: false, reason: 'invalid_credentials' };
    }
    if (t.revoked) {
      return { ok: false, reason: 'revoked' };
    }
    if (t.record.expiresAt.getTime() <= ctx.now.getTime()) {
      return { ok: false, reason: 'expired' };
    }
    if (t.record.kind === 'agent') {
      return {
        ok: true,
        identity: { type: 'agent', id: t.record.id },
        method: 'token',
        ceiling: { reason: 'out_of_scope' },
        delegation: { onBehalfOf: t.record.owner, mode: 'inherit' },
        token: t.record,
      };
    }
    return { ok: true, identity: t.record.owner, method: 'token', token: t.record };
  }
}

const REGISTRATIONS: [Function, Function][] = [
  [HarnessConfiguration, Configuration],
  [HarnessIdentityStore, IdentityStore],
  [HarnessPasswordStore, PasswordCredentialStore],
  [HarnessSessionIssuer, SessionIssuer],
  [HarnessSecretStore, SecretStore],
  [HarnessThrottle, AuthnThrottle],
  [HarnessSink, AuthnEventListener],
  [HarnessSecondSink, AuthnEventListener],
  [HarnessTokenService, TokenService],
  [HarnessMailer, PasswordMailer],
  [HarnessBlocklist, PasswordBlocklist],
  [HarnessAddressVerifier, IdentityAddressVerifier],
  [MemoryMfaEnrolmentMarks, MfaEnrolmentMarks],
];

/** Everything the container may cache for a case: the abstract keys, the fakes and the N3 classes. */
const CACHED: Function[] = [
  // AuthnAudit holds the listeners it was built with: a cached one would audit to an earlier case's listeners.
  ...new Set([...REGISTRATIONS.flat(), AuthnAudit, Hooks, DefaultHooks, HarnessHook, PasswordHasher, Argon2PasswordHasher, LocalPasswordPolicy, PasswordService, LocalPasswordService, PasswordResetService, LocalPasswordResetService, CredentialRevocation, IdentityStatusCheck, EmailCodeService, LocalEmailCodeService, AddressVerificationService, LocalAddressVerificationService, AuthenticationStrategy, LocalPasswordStrategy, AuthnMailDelivery, InlineAuthnMailDispatcher, AuthnMailRequests, EmailCodes, EmailCodeStrategy, MfaStep, EmailCodeMfaStep]),
];

/** Registers the per-case types; call once before the kit suites run (in a `before`). */
export function registerHarnessTypes(): void {
  for (const [type, as] of REGISTRATIONS) {
    DI.register(type as never).as(as);
  }
}

/**
 * Undoes `registerHarnessTypes`. `DI.unregister` keeps the emptied key, so afterwards `DI.check(TokenService)` and the like stay
 * true and `DI.resolve` throws: a later suite that needs "none registered" must not rely on `DI.check` (DI owner hand-off).
 */
export function unregisterHarnessTypes(): void {
  freshContainer();
  for (const [type] of REGISTRATIONS) {
    DI.unregister(type as never);
  }
}

/** Never DI.clearCache(): only the types this harness registered or builds. */
function freshContainer(): void {
  for (const type of CACHED) {
    DI.uncache(type);
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Objects merge key by key; anything else in `over`, arrays and null included, replaces the base value. */
function mergeOver(base: unknown, over: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = isPlainObject(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(isPlainObject(over) ? over : {})) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? mergeOver(out[k], v) : v;
  }
  return out;
}

/** Maps ConfigOverrides onto the `authn.local` keys N3 reads; the blocklist list becomes the name of HarnessBlocklist. */
function applyConfig(config: ConfigOverrides): void {
  checkSupported(config);
  const local = config.authn?.local ?? {};
  const blocklist = local.policy?.blocklist ?? null;
  const policy = { ...local.policy, blocklist: blocklist && blocklist.length > 0 ? HarnessBlocklist.name : null };
  current = {
    values: { logger: BLACK_HOLE_LOGGER, hooks: { timeoutMs: 5000, maxDepth: 8 }, authn: mergeOver(packageConfig.authn, { local: { mail: { delivery: 'InlineAuthnMailDispatcher' }, ...local, policy } }) },
    params: throttleParams(config),
    blocklist: blocklist ?? [],
    requireVerifiedAddress: config.authn?.login?.requireVerifiedAddress === true,
  };
}

export interface LocalParts {
  readonly identities: HarnessIdentityStore;
  readonly passwords: HarnessPasswordStore;
  readonly sessions: HarnessSessionIssuer;
  readonly secrets: HarnessSecretStore;
  readonly throttle: HarnessThrottle;
  readonly listeners: readonly RecordingEventListener[];
  readonly tokens: HarnessTokenService;
  readonly mailer: HarnessMailer;
  readonly hasher: Argon2PasswordHasher;
  readonly strategy: LocalPasswordStrategy;
  readonly password: LocalPasswordService;
  readonly passwordReset: PasswordResetService;
  readonly mails: AuthnMailRequests;
  readonly addressVerification: AddressVerificationService;
  readonly emailCodes: EmailCodeService;
  readonly codeStrategy: EmailCodeStrategy;
  readonly codeStep: EmailCodeMfaStep;
  readonly marks: MemoryMfaEnrolmentMarks;
}

/** A fresh container for `config`, resolved as at boot (the hasher's dummy hash is made here, D4). */
async function buildParts(config: ConfigOverrides): Promise<LocalParts> {
  applyConfig(config);
  freshContainer();
  await DI.resolve(Configuration);
  const strategy = await DI.resolve<LocalPasswordStrategy>(LocalPasswordStrategy);
  const identities = DI.resolve(IdentityStore) as HarnessIdentityStore;
  const secrets = DI.resolve(SecretStore) as HarnessSecretStore;
  const password = (await DI.resolve(PasswordService)) as LocalPasswordService;
  return {
    identities,
    passwords: DI.resolve(PasswordCredentialStore) as HarnessPasswordStore,
    sessions: DI.resolve(SessionIssuer) as HarnessSessionIssuer,
    secrets,
    throttle: DI.resolve(AuthnThrottle) as HarnessThrottle,
    listeners: ((await DI.resolve(Array.ofType(AuthnEventListener))) as unknown[]).filter((s): s is RecordingEventListener => s instanceof RecordingEventListener),
    tokens: DI.resolve(TokenService) as HarnessTokenService,
    mailer: DI.resolve(PasswordMailer) as HarnessMailer,
    hasher: (await DI.resolve(PasswordHasher)) as Argon2PasswordHasher,
    strategy,
    password,
    addressVerification: await DI.resolve(AddressVerificationService),
    emailCodes: await DI.resolve(EmailCodeService),
    passwordReset: await DI.resolve(PasswordResetService),
    mails: await DI.resolve(AuthnMailRequests),
    codeStrategy: await DI.resolve(EmailCodeStrategy),
    codeStep: await DI.resolve(EmailCodeMfaStep),
    marks: DI.resolve(MfaEnrolmentMarks) as MemoryMfaEnrolmentMarks,
  };
}

/**
 * The kit harness for N3 (README "Fakes for the service port"): the real N3 classes in DI, kit fakes around them. With
 * `emailCode`, the email code strategy and step are in the service and the `mfa` port is the step.
 */
export async function localHarness(ctx: HarnessContext, emailCode = false): Promise<Harness> {
  const p = await buildParts(ctx.config);
  const params = current.params;
  const [events, second] = p.listeners;
  let verifyCalls = 0;
  const verify = p.strategy.verify.bind(p.strategy);
  p.strategy.verify = async (c, vctx) => {
    verifyCalls++;
    return verify(c, vctx);
  };
  const service = new FakeAuthnService({
    strategies: emailCode ? [p.strategy, p.codeStrategy] : [p.strategy],
    throttle: p.throttle,
    identities: p.identities,
    links: new MemoryLinkStore(),
    linking: { jit: false, byVerifiedEmail: false },
    policy: new EnrolledMfaPolicy(emailCode ? [p.codeStep] : []),
    steps: emailCode ? [p.codeStep] : [],
    sessions: p.sessions,
    listeners: p.listeners,
    principals: new RecordingPrincipalFactory(),
    requireVerifiedAddress: current.requireVerifiedAddress,
  });

  return {
    service,
    seed: {
      async user(spec) {
        const ref = p.identities.add({ login: spec.login, email: spec.email ?? spec.login, status: spec.status });
        if (spec.password !== undefined) {
          await p.passwords.set(ref, await p.hasher.hash(spec.password));
        }
        return ref;
      },
      async setStatus(id, status) {
        p.identities.setStatus(id, status);
      },
    },
    sessions: p.sessions,
    events,
    listeners: [events, second],
    throttle: { throttle: p.throttle, params },
    password: p.password,
    passwordReset: p.passwordReset,
    addressVerification: p.addressVerification,
    emailCodes: p.emailCodes,
    passwordStore: p.passwords,
    hasher: {
      hash: (password) => p.hasher.hash(password),
      hashWith: (password, opts) => p.hasher.hashWith(password, opts),
      peakConcurrent: () => p.hasher.stats.peak,
    },
    registrar: new FakeIdentityRegistrar(p.identities, p.passwords, (password) => p.hasher.hash(password)),
    outbox: {
      async secretFor(id, purpose) {
        await p.mails.drain();
        return p.mailer.secretFor(id, purpose);
      },
      async sent(id, purpose) {
        await p.mails.drain();
        return p.mailer.sentTo(id, purpose);
      },
    },
    secrets: p.secrets,
    secretStorage: { rows: async () => p.secrets.rows() },
    tokens: p.tokens,
    spy: { verifyCalls: () => verifyCalls },
    ...(emailCode
      ? {
          mfa: {
            step: p.codeStep,
            enrol: async (id: IdentityRef) => {
              await p.marks.mark(id, p.codeStep.name);
            },
            // A challenge, then the code its mail holds.
            code: async (id: IdentityRef) => {
              await p.codeStep.challenge(id, { now: new Date(), purpose: 'request' });
              await p.mails.drain();
              return p.mailer.secretFor(id, 'code') ?? '';
            },
          },
        }
      : {}),
    async dispose() {
      await p.mails.drain();
      freshContainer();
    },
  };
}

/** Registers the A38 hook type; call in a `before`, after `registerHarnessTypes`. */
export function registerHookType(): void {
  DI.register(HarnessHook).as(ActionHook);
}

export function unregisterHookType(): void {
  freshContainer();
  DI.unregister(HarnessHook);
}

/** The harness of A38: `localHarness` whose service runs the registered HarnessHook, exposed as `flowHooks`. */
export async function hookedHarness(ctx: HarnessContext): Promise<Harness> {
  const h = await localHarness(ctx);
  return { ...h, flowHooks: DI.resolve(HarnessHook) };
}

/** The harness of A36: `localHarness` with the email code strategy and step. */
export const emailCodeHarness = (ctx: HarnessContext): Promise<Harness> => localHarness(ctx, true);

const KNOWN = { login: 'conformance@example.test', password: 'Conformance-Pass-1' };

/** runStrategyConformance subject: LocalPasswordStrategy from the same container, with session and event observers. */
export async function localStrategySubject(): Promise<StrategySubject> {
  const p = await buildParts({});
  const id = p.identities.add({ login: KNOWN.login });
  await p.passwords.set(id, await p.hasher.hash(KNOWN.password));
  let n = 0;
  return {
    strategy: p.strategy,
    valid: async () => ({ kind: 'password', login: KNOWN.login, password: KNOWN.password }),
    invalid: async () => ({ kind: 'password', login: KNOWN.login, password: `Wrong-Pass-${++n}x` }),
    unknown: async () => ({ kind: 'password', login: `nobody-${++n}@example.test`, password: `Wrong-Pass-${n}x` }),
    secretsOf: (c) => [(c as unknown as { password: string }).password],
    sessions: { count: async () => (await p.sessions.storage.storedKeys()).length },
    events: p.listeners[0],
    async dispose() {
      freshContainer();
    },
  };
}
