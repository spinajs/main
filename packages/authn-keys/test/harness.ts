import { KeyRegistry, NonceStore, SecretStore } from '@spinajs/authn/contracts';
import type { AuthenticationStrategy } from '@spinajs/authn/contracts';
import { MemoryNonceStore } from '@spinajs/authn/nonces';
import { DbNonceStore } from '@spinajs/authn-orm';
import { FakeIdentityStore, MemoryPasswordCredentialStore, MemorySecretStore, ScriptedActionHook, UnsupportedConfig, fakeSeedPort, generateKeyPair } from '@spinajs/authn-testing';
import type { ConfigOverrides, Harness, HarnessContext, KitKeyPair } from '@spinajs/authn-testing';
import { createTestAuthn } from '@spinajs/authn-testing/core';
import type { TestAuthn } from '@spinajs/authn-testing/core';
import { ActionHook } from '@spinajs/hooks';
import { signChallenge } from '../src/challenge/index.js';
import { LocalJwsSigner, StrictJwsVerifier } from '../src/jws/index.js';
import type { PrivateJwk } from '../src/jws/index.js';
import { keysOptionsFor } from './support/keys-options.js';
import type { KeysOptions } from '../src/options/index.js';
import { KeyStore, MemoryKeyStore, OrmKeyStore } from '../src/registry/index.js';
import { HttpSignatureStrategy, JwsAssertionStrategy, KeyChallengeStrategy, assertionIssuer } from '../src/strategies/index.js';
import { bootSqlite, clearKeys } from './db.js';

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

export interface KeysParts extends TestAuthn {
  readonly options: KeysOptions;
  readonly store: KeyStore;
  readonly nonces: NonceStore;
  readonly secrets: MemorySecretStore;
  readonly identities: FakeIdentityStore;
  readonly registry: KeyRegistry;
  readonly verifier: StrictJwsVerifier;
  readonly strategies: readonly AuthenticationStrategy[];
  /** Present when the parts were built with hooks. */
  readonly hook?: ScriptedActionHook;
}

/**
 * The login service over the strategies, the registry and the verifier of this package. With `hooks`, one
 * ScriptedActionHook runs on every action. The file that calls this disposes the apps (`disposeTestApps`).
 */
export async function keysParts(config: ConfigOverrides, kind: StoreKind, hooks = false): Promise<KeysParts> {
  checkConfig(config);
  const assertion = { audience: KIT_AUDIENCE, ...config.authn?.keys?.assertion };
  if (kind === 'sqlite') {
    await bootSqlite();
    await clearKeys();
  }
  const store = kind === 'sqlite' ? new OrmKeyStore() : new MemoryKeyStore();
  const nonces = kind === 'sqlite' ? new DbNonceStore() : new MemoryNonceStore();
  const secrets = new MemorySecretStore();
  const identities = new FakeIdentityStore();
  const hook = hooks ? new ScriptedActionHook() : undefined;

  const authn = await createTestAuthn({
    strategies: [
      { name: 'keys-jws', service: JwsAssertionStrategy.name },
      { name: 'keys-httpsig', service: HttpSignatureStrategy.name },
      { name: 'keys-challenge', service: KeyChallengeStrategy.name },
    ],
    identities,
    config: { authn: { ...config.authn, keys: { ...config.authn?.keys, assertion } } },
    register: (container) => {
      container.register(() => store).as(KeyStore);
      container.register(() => nonces).as(NonceStore);
      container.register(() => secrets).as(SecretStore);
      if (hook) container.register(() => hook).as(ActionHook);
    },
  });
  const { container } = authn;
  return {
    ...authn,
    options: keysOptionsFor({ assertion }),
    store,
    nonces,
    secrets,
    identities,
    registry: await container.resolve(KeyRegistry),
    verifier: await container.resolve(StrictJwsVerifier),
    strategies: [await container.resolve(JwsAssertionStrategy), await container.resolve(HttpSignatureStrategy), await container.resolve(KeyChallengeStrategy)],
    ...(hook ? { hook } : {}),
  };
}

export async function keysHarness(ctx: HarnessContext, kind: StoreKind = 'memory', hooks = false): Promise<Harness> {
  const p = await keysParts(ctx.config, kind, hooks);
  return {
    service: p.service,
    seed: fakeSeedPort(p.identities, new MemoryPasswordCredentialStore()),
    sessions: p.sessions,
    throttle: p.throttle,
    events: p.events,
    secrets: p.secrets,
    keys: p.registry,
    keyProofs: { sign: async (challenge, purpose, key) => signChallenge(challenge, purpose, KIT_AUDIENCE, key.privateKey, key.alg) },
    assertion: { audience: KIT_AUDIENCE, issuerOf: assertionIssuer },
    jws: { verifier: p.verifier, signer: new LocalJwsSigner([privateJwkOf(generateKeyPair('EdDSA'))]) },
    ...(p.hook ? { flowHooks: p.hook } : {}),
    dispose: p.dispose,
  };
}
