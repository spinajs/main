import { throttleParams } from '../../src/behaviour/index.js';
import type { HarnessContext } from '../../src/behaviour/index.js';
import { FakeBackoffThrottle, FakeIdentityStore, MemoryPasswordCredentialStore, MemorySessionIssuer, fakeSeedPort } from '../../src/fakes/index.js';
import type { MemorySessionOptions } from '../../src/fakes/index.js';
import { UnsupportedConfig } from '../../src/harness/index.js';
import type { ConfigOverrides, Harness } from '../../src/harness/index.js';

function leafKeys(o: unknown, prefix = ''): string[] {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) {
    return [prefix];
  }
  return Object.entries(o).flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k));
}

function checkConfig(config: ConfigOverrides, supported: readonly string[]): void {
  const unsupported = leafKeys(config).filter((k) => k !== '' && !supported.some((s) => k === s || k.startsWith(`${s}.`)));
  if (unsupported.length > 0) {
    throw new UnsupportedConfig(unsupported);
  }
}

const sessionOptions = (c: ConfigOverrides): MemorySessionOptions => {
  const s = c.authn?.session;
  return { idleMinutes: s?.expiration?.ttl, absoluteMinutes: s?.expiration?.maxLifetime, pendingTtlSeconds: s?.pendingTtlSeconds };
};

/** Session store facets over MemorySessionIssuer and the identity fakes. */
export function fakeStoreHarness(ctx: HarnessContext): Harness {
  checkConfig(ctx.config, ['authn.session']);
  const sessions = new MemorySessionIssuer(sessionOptions(ctx.config));
  return { sessions, sessionStorage: sessions.storage, seed: fakeSeedPort(new FakeIdentityStore(), new MemoryPasswordCredentialStore()) };
}

/** Throttle store facets over FakeBackoffThrottle. */
export function throttleHarness(ctx: HarnessContext): Harness {
  checkConfig(ctx.config, ['authn.throttle']);
  const params = throttleParams(ctx.config);
  return { throttle: { throttle: new FakeBackoffThrottle(params), params } };
}
