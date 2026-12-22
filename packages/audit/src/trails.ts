import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import type { TrailConfig } from './contracts.js';
import { AuditConfigError } from './errors.js';
import { quoted } from './guards.js';
import { assertMaskPaths } from './mask.js';
import { RETRY_DELAY } from './schema.js';
import { auditSection } from './section.js';
import type { TrailSection } from './section.js';

export const DEFAULT_TRAIL = 'default';

/** The identifiers of a security event; the `data` members are the ones `@spinajs/audit-authn` writes. */
export const SECURITY_HASH_PATHS: readonly string[] = ['actor', 'onBehalfOf', 'origin', 'dataSubject', 'data.identity', 'data.actor', 'data.ip', 'data.session'];

const BUILT_IN = new Map<string, TrailSection>([
  [DEFAULT_TRAIL, { table: 'audit_event' }],
  ['history', { table: 'orm_history' }],
  ['security', { store: 'LogAuditStore', hash: SECURITY_HASH_PATHS }],
]);

// Laid under the built-in trail and the configured one: as schema defaults they would hide what a built-in trail sets.
const TRAIL_DEFAULTS: Required<Pick<TrailSection, 'store' | 'connection' | 'onFailure' | 'integrity' | 'omit' | 'mask' | 'hash'>> = {
  store: 'TableAuditStore',
  connection: 'default',
  onFailure: 'continue',
  integrity: 'none',
  omit: [],
  mask: [],
  hash: [],
};
const RETRY_DEFAULTS = { attempts: 3, delay: 100 };

export interface DeferredConfig {
  readonly flushMs: number;
  readonly maxBatch: number;
  readonly maxBuffered: number;
  readonly timeoutMs: number;
  /** How long a target may stay blocked behind an append that does not settle before its order is given up; default 10 × timeoutMs. */
  readonly blockCeilingMs: number;
}

// Bounded so that audit_<trail> fits the schema's 63-character table names.
const DERIVABLE = /^[a-z][a-z0-9_]{0,56}$/;

function tableOf(name: string, raw: TrailSection): string {
  if (raw.table !== undefined) return raw.table;
  if (!DERIVABLE.test(name)) throw new AuditConfigError(`audit: trail ${quoted(name)} has no table, and its name is not a plain identifier (${DERIVABLE.source}) to derive audit_<trail> from; set audit.trails.${name}.table`);
  return `audit_${name}`;
}

function delayMs(value: number | string): number {
  if (typeof value === 'number') return value;
  const [, amount, unit] = RETRY_DELAY.exec(value) ?? [];
  return Number(amount) * (unit === 's' ? 1000 : unit === 'm' ? 60000 : 1);
}

/** The built-in trails, then the configured ones. */
export function trailNames(container: IContainer = DI.RootContainer): readonly string[] {
  return [...new Set([...BUILT_IN.keys(), ...Object.keys(auditSection(container).trails)])];
}

export function deferredConfig(container: IContainer = DI.RootContainer): DeferredConfig {
  const { blockCeilingMs, ...deferred } = auditSection(container).deferred;
  // Derived from another key, which a schema default cannot be.
  return { ...deferred, blockCeilingMs: blockCeilingMs ?? 10 * deferred.timeoutMs };
}

/** The trail as `container` configures it, laid over the built-in trail of the same name and the defaults. Read on every call. */
export function trailConfig(name: string = DEFAULT_TRAIL, container: IContainer = DI.RootContainer): TrailConfig {
  const { trails } = auditSection(container);
  const own = Object.hasOwn(trails, name) ? trails[name] : undefined;
  const builtIn = BUILT_IN.get(name);
  if (own === undefined && builtIn === undefined) throw new AuditConfigError(`audit: no trail named ${quoted(name)} (configured: ${trailNames(container).join(', ')})`);

  const raw = { ...TRAIL_DEFAULTS, ...builtIn, ...own };
  const retry = { ...RETRY_DEFAULTS, ...raw.retry };
  const config: TrailConfig = {
    name,
    store: raw.store,
    table: tableOf(name, raw),
    connection: raw.connection,
    onFailure: raw.onFailure,
    retry: { attempts: retry.attempts, delayMs: delayMs(retry.delay) },
    integrity: raw.integrity,
    omit: raw.omit,
    mask: raw.mask,
    hash: raw.hash,
    retentionDays: raw.retentionDays,
    sink: raw.sink,
    reader: raw.reader,
    archiveConnection: raw.archiveConnection,
  };
  assertMaskPaths(`trail ${quoted(name)}`, { omit: config.omit, mask: config.mask, hash: config.hash });
  return config;
}
