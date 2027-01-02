import { AuthnEventListener, AuthnThrottle, KeyStore, NonceStore, SecretStore } from '@spinajs/authn/contracts';
import { FakeBackoffThrottle, MemoryKeyStore, MemorySecretStore, throttleParams } from '@spinajs/authn-testing';
import { MemoryNonceStore } from '@spinajs/authn/nonces';
import type { IContainer } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import { MessageBus } from '@spinajs/message-bus';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { DefaultKeyRegistry } from '../../src/registry/index.js';

/** What the app uses in place of its own services; memory doubles stand in for a store, secrets, throttle or nonces left out, and null registers no nonce store. */
export interface KeysFakes {
  readonly store?: KeyStore;
  readonly secrets?: SecretStore;
  readonly throttle?: AuthnThrottle;
  readonly nonces?: NonceStore | null;
  readonly bus?: MessageBus;
  /** Settings of the cache `authn-keys`. */
  readonly cache?: Record<string, unknown>;
  /** Caches beside `authn-keys`. */
  readonly caches?: Record<string, unknown>;
  readonly listeners?: readonly AuthnEventListener[];
  readonly hooks?: readonly ActionHook[];
  /** What else the app needs, for a test of more than the key services. */
  readonly register?: (container: IContainer) => void;
}

export interface KeysApp extends TestApp {
  readonly registry: DefaultKeyRegistry;
}

/** An application with the key services and the given `authn` configuration. Dispose it with `afterEach(disposeTestApps)`. */
export async function keysApp(authn: Record<string, unknown> = {}, fakes: KeysFakes = {}): Promise<KeysApp> {
  const { store = new MemoryKeyStore(), secrets = new MemorySecretStore(), throttle = new FakeBackoffThrottle(throttleParams()), nonces = new MemoryNonceStore(), bus, cache = {}, caches = {}, listeners = [], hooks = [], register } = fakes;
  const app = await createTestApp({
    scope: 'child',
    bootstrap: false,
    config: { authn, cache: { ttlJitter: 0, caches: { ...caches, 'authn-keys': cache } } },
    register: (container) => {
      container.register(() => store).as(KeyStore);
      container.register(() => secrets).as(SecretStore);
      container.register(() => throttle).as(AuthnThrottle);
      if (nonces) container.register(() => nonces).as(NonceStore);
      if (bus) container.register(() => bus).as(MessageBus);
      for (const listener of listeners) container.register(() => listener).as(AuthnEventListener);
      for (const hook of hooks) container.register(() => hook).as(ActionHook);
      register?.(container);
    },
  });
  return Object.assign(app, { registry: await app.resolve(DefaultKeyRegistry) });
}
