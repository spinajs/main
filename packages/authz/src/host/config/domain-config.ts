import { deepFreeze, isPlainObject } from '@spinajs/util';
import type { CombineConfig } from '../../engine/routes.js';
import { ROOT_DOMAIN } from '../../contracts/service.js';

export interface PermissionConfig {
  readonly description?: string;
  readonly fields?: boolean;
  readonly list?: boolean;
  readonly consistency?: 'cached' | 'fresh';
  readonly types?: readonly string[];
  readonly implies?: readonly string[];
}

export interface DomainConfig {
  readonly domain: string;
  readonly parent?: string;
  readonly permissions: Readonly<Record<string, PermissionConfig>>;
  readonly combine: CombineConfig;
  readonly disable: readonly string[];
  /** The models this level activates, by the class (or factory function) name they are registered under AuthorizationModel with; undefined: none of its own. */
  readonly models?: readonly string[];
  readonly engine: { readonly explain: boolean; readonly modelTimeoutMs: number; readonly maxDelegation: number };
  readonly fields: { readonly neverRead: readonly string[]; readonly writeMode: 'strip' | 'reject' };
  readonly cache: { readonly maxEntries: number; readonly ttlSeconds: number };
  readonly audit: { readonly denials: boolean; readonly runAs: boolean; readonly unscoped: boolean; readonly service?: string };
  readonly bus: { readonly service?: string };
  readonly principals: { readonly anonymousEnabled: boolean; readonly companions: 'allow' | 'refuse' };
  /** Root-level only: every domain logs to the same sink. `captureInputs` unset: on outside production. */
  readonly decisionLog: { readonly mode: 'off' | 'deny' | 'sampled' | 'all'; readonly allowSampleRate: number; readonly captureInputs?: boolean; readonly service?: string; readonly batch: { readonly size: number; readonly flushMs: number } };
}

/** The value at `path` in `tree`, by own properties only: a domain named 'constructor' must not resolve through the prototype. */
export function configAt(tree: unknown, path: readonly string[]): unknown {
  let cur = tree;
  for (const seg of path) {
    if (!isPlainObject(cur) || !Object.hasOwn(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

// Copies plain data so the result never aliases the configuration objects.
function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clone) as unknown as T;
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)])) as T;
  return value;
}

/**
 * The configuration of the last domain of `lineage` (root first) in the `authz` tree. The schema has checked every
 * level and filled the root with its defaults, so this only merges: a key comes from the nearest level that sets it.
 */
export function readDomainConfig(tree: unknown, lineage: readonly string[]): DomainConfig {
  const domain = lineage[lineage.length - 1] ?? ROOT_DOMAIN;
  const levels = [tree, ...lineage.filter((n) => n !== ROOT_DOMAIN).map((n) => configAt(tree, ['domains', n]))];
  const own = levels[levels.length - 1];

  const merged = (path: readonly string[], keys: readonly string[]): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const level of levels) {
      for (const key of keys) {
        const v = configAt(level, [...path, key]);
        if (v !== undefined) out[key] = clone(v);
      }
    }
    return out;
  };

  const engine = merged(['engine'], ['explain', 'modelTimeoutMs', 'maxDelegation']) as unknown as DomainConfig['engine'];
  const cache = merged(['cache'], ['maxEntries', 'ttlSeconds']) as unknown as DomainConfig['cache'];
  const audit = merged(['audit'], ['denials', 'runAs', 'unscoped', 'service']) as unknown as DomainConfig['audit'];
  // Unlike the other principals keys, a domain sets this one for itself and its children.
  const companions = merged(['principals'], ['companions']).companions as 'allow' | 'refuse';
  const fields: DomainConfig['fields'] = {
    neverRead: merged(['fields'], ['neverRead']).neverRead as string[],
    writeMode: merged(['fields', 'write'], ['mode']).mode as 'strip' | 'reject',
  };

  // combine is taken whole from the nearest level, never merged key by key.
  const combine = merged([], ['combine']).combine as CombineConfig;

  const busService = configAt(tree, ['bus', 'service']) as string | undefined;
  const decisionLog = clone(configAt(tree, ['decisionLog'])) as DomainConfig['decisionLog'];
  const anonymousEnabled = configAt(tree, ['principals', 'anonymous', 'enabled']) as boolean;
  const parent = levels.length > 1 ? (configAt(own, ['parent']) as string | undefined) : undefined;
  const models = configAt(own, ['models']) as string[] | undefined;

  const result: DomainConfig = {
    domain,
    ...(parent !== undefined ? { parent } : {}),
    ...(models !== undefined ? { models: clone(models) } : {}),
    permissions: clone((configAt(own, ['permissions']) ?? {}) as Record<string, PermissionConfig>),
    combine,
    disable: clone((configAt(own, ['disable']) ?? []) as string[]),
    engine,
    fields,
    cache,
    audit,
    bus: busService === undefined ? {} : { service: busService },
    principals: { anonymousEnabled, companions },
    decisionLog,
  };
  return deepFreeze(result);
}
