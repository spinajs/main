import { OIDC_SIGNING_ALGORITHMS } from '../../src/contracts.js';
import { AUTHN_OIDC_RATE_LIMITS, AUTHN_OIDC_SESSION_RATE_LIMITS } from '../../src/options/schema.js';
import type { ConfiguredOidc, ConfiguredProvider, OidcProviderOptions } from '../../src/options/options.js';
import { OidcProviders } from '../../src/providers.js';
import { recordingLog } from './recording-log.js';
import { bindConfigurationContainer } from '@spinajs/configuration';
import { fakeContainer } from '@spinajs/testing';

/** `raw` as the schema would hand it over: defaults filled. test/config-schema.test.ts pins this function to the schema. */
export function withSchemaDefaults(raw: unknown): ConfiguredOidc {
  const input = (raw ?? {}) as { providers?: Record<string, Record<string, unknown>>; redirects?: Record<string, string>; rateLimit?: Record<string, unknown> };
  const providers = Object.fromEntries(
    Object.entries(input.providers ?? {}).map(([name, p]) => [
      name,
      { clockSkewSeconds: 30, algorithms: [...OIDC_SIGNING_ALGORITHMS], requiredClaims: {}, authorizationParams: {}, ...p, linking: { jit: false, byVerifiedEmail: false, ...(p.linking as object | undefined) }, logout: { storeIdToken: false, ...(p.logout as object | undefined) } },
    ]),
  );
  const rateLimit = Object.fromEntries(Object.entries({ ...AUTHN_OIDC_RATE_LIMITS, ...AUTHN_OIDC_SESSION_RATE_LIMITS }).map(([name, settings]) => [name, { ...settings }]));
  return { providers, redirects: { success: '/', failure: '/', ...input.redirects }, rateLimit: { ...rateLimit, ...input.rateLimit } } as unknown as ConfiguredOidc;
}

interface OptionsExtra {
  /** The global switches; default both on, so nothing is warned about. */
  readonly linking?: { readonly jit: boolean; readonly byVerifiedEmail: boolean };
  /** Gets the warnings. */
  readonly warnings?: string[];
}

class Options extends OidcProviders {
  public override optionsOf(name: string, provider: ConfiguredProvider): OidcProviderOptions {
    return super.optionsOf(name, provider);
  }
}

/** The options `OidcProviders` builds in `env` for each provider of a validated `authn.oidc`, without resolving it. */
export function optionsOf(config: ConfiguredOidc, env: string | undefined, extra: OptionsExtra = {}): ReadonlyMap<string, OidcProviderOptions> {
  const built = bindConfigurationContainer(new Options(), fakeContainer({ 'authn.linking': extra.linking ?? { jit: true, byVerifiedEmail: true } }));
  Object.defineProperty(built, 'Log', { value: recordingLog(extra.warnings ?? []) });
  built.env = env;
  return new Map(Object.entries(config.providers).map(([name, provider]) => [name, built.optionsOf(name, provider)]));
}

/** {@link optionsOf} for a raw `authn.oidc`, its defaults filled. */
export function readOidcOptions(raw: unknown, env: string | undefined, extra: OptionsExtra = {}): ReadonlyMap<string, OidcProviderOptions> {
  return optionsOf(withSchemaDefaults(raw), env, extra);
}
