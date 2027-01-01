import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AuthnContext, AuthnEventListener, Credentials, KeyChallenge, KeyOwner, KeyRegistry, NonceStore, SignedRequest } from '@spinajs/authn/contracts';
import { MemoryNonceStore } from '@spinajs/authn/nonces';
import { DbNonceStore } from '@spinajs/authn-orm';
import { EnrolledMfaPolicy, FakeAuthnService, FakeBackoffThrottle, FakeClock, FakeIdentityStore, MemoryLinkStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory, ScriptedActionHook, UnsupportedConfig, fakeSeedPort, generateKeyPair, signCompactJws, signHttpRequest, throttleParams } from '@spinajs/authn-testing';
import type { ConfigOverrides, Harness, HarnessContext, HttpSigParams, KitKeyPair } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';
import { signChallenge } from '../src/challenge/index.js';
import { LocalJwsSigner, StrictJwsVerifier } from '../src/jws/index.js';
import type { PrivateJwk } from '../src/jws/index.js';
import { keysApp } from './support/keys-app.js';
import type { KeysApp } from './support/keys-app.js';
import { MemoryKeyStore, OrmKeyStore } from '../src/registry/index.js';
import type { DefaultKeyRegistry, KeyStore } from '../src/registry/index.js';
import { HttpSignatureStrategy, JwsAssertionStrategy, KeyChallengeStrategy, assertionIssuer } from '../src/strategies/index.js';
import { bootSqlite } from './db.js';

export type StoreKind = 'memory' | 'sqlite';

export const KIT_AUDIENCE = 'kit-keys-aud';

const SUPPORTED = ['authn.throttle', 'authn.keys.assertion'];

function leafKeys(o: unknown, prefix = ''): string[] {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) {
    return [prefix];
  }
  return Object.entries(o).flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k));
}

function checkConfig(config: ConfigOverrides): void {
  const unsupported = leafKeys(config).filter((k) => k !== '' && !SUPPORTED.some((s) => k === s || k.startsWith(`${s}.`)));
  if (unsupported.length > 0) {
    throw new UnsupportedConfig(unsupported);
  }
}

export const privateJwkOf = (kp: KitKeyPair, kid = kp.kid): PrivateJwk => {
  const j = kp.privateKey.export({ format: 'jwk' }) as Record<string, string>;
  return { kty: j.kty, crv: j.crv, kid, x: j.x, ...(j.y ? { y: j.y } : {}), d: j.d };
};

export interface KeysParts {
  readonly app: KeysApp;
  readonly store: KeyStore;
  readonly nonces: NonceStore;
  readonly secrets: MemorySecretStore;
  readonly throttle: FakeBackoffThrottle;
  readonly events: RecordingEventListener;
  readonly listeners: AuthnEventListener[];
  readonly identities: FakeIdentityStore;
  readonly sessions: MemorySessionIssuer;
  readonly registry: DefaultKeyRegistry;
  readonly verifier: StrictJwsVerifier;
  readonly strategies: readonly [JwsAssertionStrategy, HttpSignatureStrategy, KeyChallengeStrategy];
  readonly service: FakeAuthnService;
  /** Present when the parts were built with hooks. */
  readonly hook?: ScriptedActionHook;
}

/**
 * Everything one case needs, sharing one identity store, throttle and sink list. With `hooks`, the
 * registry runs one ScriptedActionHook on every action.
 */
export async function keysParts(config: ConfigOverrides, kind: StoreKind, hooks = false): Promise<KeysParts> {
  checkConfig(config);
  let store: KeyStore;
  let nonces: NonceStore;
  if (kind === 'sqlite') {
    await bootSqlite();
    store = new OrmKeyStore();
    nonces = new DbNonceStore();
  } else {
    store = new MemoryKeyStore();
    nonces = new MemoryNonceStore();
  }
  const secrets = new MemorySecretStore();
  const params = throttleParams(config);
  const throttle = new FakeBackoffThrottle(params);
  const events = new RecordingEventListener();
  const listeners: AuthnEventListener[] = [events];
  const identities = new FakeIdentityStore();
  const sessions = new MemorySessionIssuer();
  const hook = hooks ? new ScriptedActionHook() : undefined;
  const keys = { assertion: { audience: KIT_AUDIENCE, ...config.authn?.keys?.assertion } };
  const app = await keysApp({ keys }, { store, secrets, throttle, nonces, listeners, hooks: hook ? [hook] : [] });
  const registry = app.registry;
  const verifier = await app.resolve(StrictJwsVerifier);
  const strategies = [await app.resolve(JwsAssertionStrategy), await app.resolve(HttpSignatureStrategy), await app.resolve(KeyChallengeStrategy)] as const;
  const service = new FakeAuthnService({
    strategies,
    throttle,
    identities,
    links: new MemoryLinkStore(),
    linking: { jit: false, byVerifiedEmail: false },
    policy: new EnrolledMfaPolicy([]),
    steps: [],
    sessions,
    listeners,
    principals: new RecordingPrincipalFactory(),
  });
  return { app, store, nonces, secrets, throttle, events, listeners, identities, sessions, registry, verifier, strategies, service, ...(hook ? { hook } : {}) };
}

export const SVC: KeyOwner & { type: 'service' } = { type: 'service', id: 'runner-1' };
export const ALICE: KeyOwner & { type: 'user' } = { type: 'user', id: 'alice' };
export const ADMIN = { type: 'user', id: 'admin' };

/** A service that registers keys and signs its requests with them, at the time of `clock`. */
export function serviceClient(registry: KeyRegistry, clock = new FakeClock()) {
  const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => clock.ctx({ purpose: 'request', ...over });
  const nowS = (): number => Math.floor(clock.now().getTime() / 1000);
  const add = async (kp: KitKeyPair = generateKeyPair('EdDSA'), over: object = {}) => {
    const r = await registry.register({ owner: SVC, actor: ADMIN, jwk: kp.publicJwk, ...over }, ctx());
    assert.ok(r.ok, JSON.stringify(r));
    return { kp, kid: r.key.kid };
  };
  const assertion = (kp: KitKeyPair, kid: string, claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}): Credentials => ({
    kind: 'jws-assertion',
    jws: signCompactJws({ alg: kp.alg, kid, typ: 'spinajs-client+jwt', ...header }, { iss: assertionIssuer(SVC), aud: KIT_AUDIENCE, iat: nowS(), exp: nowS() + 60, jti: randomUUID(), ...claims }, kp),
  });
  const signed = (kp: KitKeyPair, kid: string, params: HttpSigParams = {}, req: Parameters<typeof signHttpRequest>[0] = { method: 'GET', targetUri: 'https://api.kit.test/v1/items' }): SignedRequest =>
    signHttpRequest(req, kp, kid, { created: nowS(), expires: nowS() + 300, nonce: randomUUID(), ...params });
  const cred = (request: SignedRequest): Credentials => ({ kind: 'http-signature', request });
  return { clock, ctx, nowS, add, assertion, signed, cred };
}

/** A user who proves with a signed challenge that a key is theirs. */
export function userClient(registry: KeyRegistry, clock = new FakeClock()) {
  const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => clock.ctx(over);
  const challenge = async (owner = ALICE): Promise<KeyChallenge> => {
    const r = await registry.challenge({ purpose: 'register', owner }, ctx());
    assert.ok(r.ok);
    return r.challenge;
  };
  const proofFor = async (kp: KitKeyPair, owner = ALICE, ch?: KeyChallenge) => {
    const c = ch ?? (await challenge(owner));
    return { challengeId: c.id, signature: signChallenge(c, 'register', KIT_AUDIENCE, kp.privateKey, kp.alg) };
  };
  return { clock, ctx, challenge, proofFor };
}

/** The parts of one case, with a service that uses them. */
export async function keysWorld({ clock, kind = 'memory', config = {} }: { clock?: FakeClock; kind?: StoreKind; config?: ConfigOverrides } = {}) {
  const p = await keysParts(config, kind);
  return { p, ...serviceClient(p.registry, clock) };
}

export async function keysHarness(ctx: HarnessContext, kind: StoreKind = 'memory', hooks = false): Promise<Harness> {
  const p = await keysParts(ctx.config, kind, hooks);
  return {
    service: p.service,
    seed: fakeSeedPort(p.identities, new MemoryPasswordCredentialStore()),
    sessions: p.sessions,
    throttle: { throttle: p.throttle, params: throttleParams(ctx.config) },
    events: p.events,
    secrets: p.secrets,
    keys: p.registry,
    keyProofs: { sign: async (challenge, purpose, key) => signChallenge(challenge, purpose, KIT_AUDIENCE, key.privateKey, key.alg) },
    assertion: { audience: KIT_AUDIENCE, issuerOf: assertionIssuer },
    jws: { verifier: p.verifier, signer: new LocalJwsSigner([privateJwkOf(generateKeyPair('EdDSA'))]) },
    ...(p.hook ? { flowHooks: p.hook } : {}),
    dispose: disposeTestApps,
  };
}
