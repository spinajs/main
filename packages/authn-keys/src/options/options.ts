import type { KeyAlgorithm } from '@spinajs/authn/contracts';

/** `authn.keys` as the schema validates and defaults it. */
export interface KeysConfig {
  readonly algorithms: readonly KeyAlgorithm[];
  readonly challenge: { readonly ttlSeconds: number; readonly audience: string | null };
  readonly assertion: { readonly typ: string; readonly audience: string | null; readonly maxLifetimeSeconds: number; readonly skewSeconds: number };
  readonly httpSignature: { readonly maxAgeSeconds: number; readonly skewSeconds: number; readonly requiredComponents: readonly string[] };
  readonly cache: KeyCacheOptions;
}

/** `authn.keys.cache`: how long `KeyRegistry.byId` serves a key from memory. */
export interface KeyCacheOptions {
  /** 0 turns the cache off. */
  readonly ttlSeconds: number;
  readonly maxEntries: number;
}

/** `authn.keys` (design §22.5) after defaults. */
export interface KeysOptions {
  readonly algorithms: readonly KeyAlgorithm[];
  readonly challenge: {
    readonly ttlSeconds: number;
    /** What clients put in a challenge's signing input; default: assertion.audience. Challenges need one of them. */
    readonly audience: string | null;
  };
  readonly assertion: {
    readonly typ: string;
    /** Required once a strategy that reads assertions is listed. */
    readonly audience: string | null;
    readonly maxLifetimeSeconds: number;
    readonly skewSeconds: number;
  };
  readonly httpSignature: {
    readonly maxAgeSeconds: number;
    readonly skewSeconds: number;
    readonly requiredComponents: readonly string[];
  };
  readonly cache: KeyCacheOptions;
}

const derived = new WeakMap<object, KeysOptions>();

/**
 * The options of a validated `authn.keys`: frozen, with the challenge audience falling back to the assertion audience.
 * Cached per config object, so a reloaded configuration gives fresh options. Takes options it returned as they are.
 */
export function keysOptionsOf(config: KeysConfig): KeysOptions {
  let options = derived.get(config);
  if (!options) {
    options = Object.freeze({
      algorithms: Object.freeze([...config.algorithms]),
      challenge: Object.freeze({ ttlSeconds: config.challenge.ttlSeconds, audience: config.challenge.audience ?? config.assertion.audience }),
      assertion: Object.freeze({ ...config.assertion }),
      httpSignature: Object.freeze({ ...config.httpSignature, requiredComponents: Object.freeze([...config.httpSignature.requiredComponents]) }),
      cache: Object.freeze({ ...config.cache }),
    });
    derived.set(config, options);
    derived.set(options, options);
  }
  return options;
}
