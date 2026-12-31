import * as fc from 'fast-check';
import { CacheKeys, CacheScope, CacheStore, DEFAULT_CACHE, MemoryCacheStore } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Injectable, NewInstance } from '@spinajs/di';
import type { Constructor, IContainer } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import type { ModelBase } from '@spinajs/orm';
import { createTestApp } from '@spinajs/testing';
import { createTestDatabase } from '../database.js';
import './migration.js';
import { CtClient, CtNode, CtOrder, CtOrderItem, CtTag } from './models.js';
import { TransparencyRunner } from './runner.js';
import { TransparencyScope } from './scope.js';
import { transparencySteps } from './steps.js';
import type { TransparencyStep } from './steps.js';
import type { CacheTransparencySubject, TransparencyDeclaration } from './subject.js';

export * from './models.js';
export { CacheTransparencyTables_2026_11_25_00_00_00 } from './migration.js';
export { TransparencyViolation } from './runner.js';
export type { CacheTransparencySubject, TransparencyDeclaration, TransparencyRefusal } from './subject.js';
export type { OverlapStep, ReadStep, SavepointStep, TransactionStep, TransparencyStep, WriteStep } from './steps.js';

export type TransparencyStore = 'memory' | 'tiered' | 'slow';

export interface CacheTransparencyOptions {
  readonly subject: CacheTransparencySubject;
  readonly dialect: 'sqlite' | 'pglite';
  readonly store: TransparencyStore;
  /** Generated sequences; default CACHE_TRANSPARENCY_RUNS, else 300. */
  readonly runs?: number;
  /** fast-check's seed; default CACHE_TRANSPARENCY_SEED, else TRANSPARENCY_SEED_ON_PULL_REQUESTS. */
  readonly seed?: number;
  /** Longest sequence; default 12. */
  readonly maxSteps?: number;
  /** Shrink a failing sequence before reporting it; default true. */
  readonly shrink?: boolean;
  /** Sequences fast-check runs before the generated ones: the case a mutant test needs. */
  readonly examples?: ReadonlyArray<readonly TransparencyStep[]>;
  /** More of `cache.*`, laid over the suite's own `ttlJitter` and `caches`. */
  readonly cache?: Readonly<Record<string, unknown>>;
  readonly register?: (container: IContainer) => unknown;
}

export interface CacheTransparencyReport {
  readonly runs: number;
  readonly reads: number;
  readonly refusals: number;
  /** Overlap steps whose first read was held across the write; 0 means no read overlapped one. */
  readonly overlaps: number;
  readonly hits: number | undefined;
}

export const TRANSPARENCY_RUNS_ON_PULL_REQUESTS = 300;

/** What the suite declares cacheable; ct_order_tag stays undeclared (decision T2). */
export const TRANSPARENCY_DECLARATIONS: ReadonlyArray<readonly [Constructor<ModelBase>, TransparencyDeclaration]> = [
  [CtClient, { ttl: '1h' }],
  [CtTag, { ttl: '1h' }],
  [CtOrder, { partitionBy: ['client_id'] }],
  [CtOrderItem, { partitionBy: ['order_id'] }],
  [CtNode, { partitionBy: ['parent_id'] }],
];

/** A memory store whose bumps land one macrotask late, as a remote store's do: the store 'slow'. */
@NewInstance()
@Injectable(CacheStore)
export class SlowBumpStore extends MemoryCacheStore {
  public override async bump(bumps: readonly TagBump[]): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await super.bump(bumps);
  }
}

const STORES: Readonly<Record<TransparencyStore, Readonly<Record<string, string>>>> = {
  memory: { store: 'MemoryCacheStore' },
  tiered: { store: 'TieredCacheStore', upper: 'MemoryCacheStore', lower: 'MemoryCacheStore', consistency: 'eventual' },
  slow: { store: 'SlowBumpStore' },
};

const SILENT_LOGGER = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

function wholeNumber(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new InvalidArgument(`${name} must be a whole number, got '${raw}'`);
  return value;
}

/** A run that names no seed repeats these sequences, so a pull request fails only for what its branch changed. */
export const TRANSPARENCY_SEED_ON_PULL_REQUESTS = 20261125;

/** fast-check prints `seed` and `path` of a failure; the two variables replay it. A path belongs to the seed of the environment only. */
function replay(seed: number | undefined): { seed: number; path?: string } {
  if (seed !== undefined) return { seed };
  const path = process.env.CACHE_TRANSPARENCY_PATH;
  return { seed: wholeNumber('CACHE_TRANSPARENCY_SEED') ?? TRANSPARENCY_SEED_ON_PULL_REQUESTS, ...(path === undefined || path === '' ? {} : { path }) };
}

/** The registered scope must be the one the cache reads, or the suite would compare a cache with itself. */
async function transparencyScope(container: IContainer): Promise<TransparencyScope> {
  const scope = container.resolve(Array.ofType(CacheScope)).find((candidate): candidate is TransparencyScope => candidate instanceof TransparencyScope);
  if (scope === undefined || (await scope.bypassing(() => Promise.resolve(container.resolve(CacheKeys).storeKey(DEFAULT_CACHE, 'probe')))) !== null) {
    throw new InvalidOperation('cacheTransparency: the cache does not read the TransparencyScope the suite registered');
  }
  return scope;
}

/** Generated sequences of writes and reads; every read through the cache must answer what it answers without it. */
export async function cacheTransparency(options: CacheTransparencyOptions): Promise<CacheTransparencyReport> {
  for (const [model, declaration] of TRANSPARENCY_DECLARATIONS) options.subject.declare(model, declaration);
  const runs = options.runs ?? wholeNumber('CACHE_TRANSPARENCY_RUNS') ?? TRANSPARENCY_RUNS_ON_PULL_REQUESTS;
  const database = await createTestDatabase({ dialect: options.dialect });
  const app = await createTestApp({
    name: `cache transparency, ${options.dialect}, ${options.store}`,
    config: {
      logger: SILENT_LOGGER,
      db: { DefaultConnection: 'default', Connections: [database.config] },
      cache: { ttlJitter: 0, caches: { default: STORES[options.store] }, ...options.cache },
    },
    register: (container) => {
      container.register(TransparencyScope).as(CacheScope);
      return options.register?.(container);
    },
  });
  try {
    const orm = await database.migrate(app.container);
    const driver = orm.Connections.get('default');
    if (driver === undefined) throw new InvalidOperation('cacheTransparency: the default connection did not open');
    const runner = new TransparencyRunner(driver, options.subject, await transparencyScope(app.container));
    try {
      await fc.assert(
        fc.asyncProperty(transparencySteps(options.maxSteps ?? 12), (steps) => runner.runCase(steps)),
        {
          numRuns: runs,
          endOnFailure: options.shrink === false,
          examples: options.examples?.map((steps): [TransparencyStep[]] => [[...steps]]),
          ...replay(options.seed),
        },
      );
    } finally {
      runner.dispose();
    }
    return { runs, reads: runner.reads, refusals: runner.refusals, overlaps: runner.overlaps, hits: options.subject.hits?.() };
  } finally {
    await app.dispose();
    await database.dispose();
  }
}
