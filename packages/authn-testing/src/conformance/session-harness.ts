import type { SessionIssuer } from '@spinajs/authn/contracts';
import type { HarnessFactory } from '../behaviour/types.js';
import { FakeIdentityStore } from '../fakes/identity.js';
import { MemoryPasswordCredentialStore } from '../fakes/passwords.js';
import { fakeSeedPort } from '../fakes/seed.js';
import { UnsupportedConfig } from '../harness/errors.js';
import type { SessionStoragePort } from '../harness/ports.js';

/** What a store package hands the kit: the issuer over its store, raw access to the stored rows, and cleanup. */
export interface SessionBackend {
  readonly issuer: SessionIssuer;
  readonly storage: SessionStoragePort;
  dispose(): Promise<void>;
}

/** Builds a backend for one case from the `authn.session` configuration the case asks for. */
export type SessionBackendFactory = (sessionConfig: Record<string, unknown>) => Promise<SessionBackend>;

/**
 * Harness factory for `runSessionIssuerConformance` over the session store named `service`: the case's `authn.session`
 * settings over the shipped defaults. Any other setting is an `UnsupportedConfig`.
 */
export function sessionKitHarness(service: string, factory: SessionBackendFactory): HarnessFactory {
  return async (ctx) => {
    const { authn, ...rest } = ctx.config;
    const { session, ...otherAuthn } = authn ?? {};
    const unsupported = [...Object.keys(rest).filter((k) => k !== 'env'), ...Object.keys(otherAuthn).map((k) => `authn.${k}`)];
    if (unsupported.length) {
      throw new UnsupportedConfig(unsupported);
    }

    const backend = await factory({
      service,
      expiration: { service: 'SlidingCappedExpiration', ttl: session?.expiration?.ttl ?? 30, maxLifetime: session?.expiration?.maxLifetime ?? 480 },
      pendingTtlSeconds: session?.pendingTtlSeconds ?? 300,
    });

    return {
      sessions: backend.issuer,
      sessionStorage: backend.storage,
      seed: fakeSeedPort(new FakeIdentityStore(), new MemoryPasswordCredentialStore()),
      dispose: () => backend.dispose(),
    };
  };
}
