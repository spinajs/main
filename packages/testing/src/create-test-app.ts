import { DI, Bootstrapper, Service } from '@spinajs/di';
import type { Class, IContainer, ContainerSnapshot } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log } from '@spinajs/log-common';
import { CONFIGURATION_SCHEMA } from '@spinajs/configuration-common';
import type { IConfigurationSchema } from '@spinajs/configuration-common';
import { configurationOf } from './configuration-of.js';
import { finishContractTesting, installContractTesting } from './contract.js';
import type { ContractTestingHandle, ContractTestingOptions, ContractViolation } from './contract.js';

export interface TestAppOptions {
  /** Plain config object; replaces FrameworkConfiguration subclassing in tests. Exclusive with `configuration`. */
  config?: Record<string, unknown>;
  /** An existing FrameworkConfiguration subclass. Exclusive with `config`. */
  configuration?: Class<Configuration>;
  /** Extra JSON schemas registered as '__configurationSchema__' before Configuration resolves. */
  schemas?: Array<IConfigurationSchema | (IConfigurationSchema & Record<string, unknown>)>;
  /** Registrations applied before anything resolves. */
  register?: (container: IContainer) => unknown;
  /** APP_ENV for this app; default 'test'. Only used with `config`. */
  env?: string;
  /** Resolve these after Configuration (Bootstrappers run first). */
  resolve?: Array<Class<unknown> | string>;
  /** 'root': snapshot/restore the root container (default). 'child': an isolating child container. */
  scope?: 'root' | 'child';
  /** Run every registered Bootstrapper before Configuration resolves. Default true. */
  bootstrap?: boolean;
  /**
   * Root scope: milliseconds a boot may take before it is abandoned (rejected, root restored, slot freed). Default 30000;
   * 0 or Infinity disables it. Keep it below the mocha hook timeout, or the hook fails first and the stuck boot holds the slot.
   */
  bootTimeout?: number;
  /** Validate every http response against the manifest's derived schemas; `dispose()` rejects when any response broke its contract. Needs the http package. */
  contractTesting?: boolean | ContractTestingOptions;
  /** Root scope: how this app is named in "still booting" / "already live" errors. */
  name?: string;
}

export interface TestApp {
  readonly container: IContainer;
  readonly config: Configuration;
  /** Contract violations recorded so far; empty without `contractTesting`. */
  readonly contractViolations: readonly ContractViolation[];
  resolve<T>(type: Class<T> | string): Promise<T>;
  /** Root scope: restores the root snapshot. Child scope: disposes the child. Idempotent. */
  dispose(): Promise<void>;
}

const DEFAULT_BOOT_TIMEOUT = 30_000;

const open = new Set<TestApp>();

interface RootClaim {
  readonly name: string;
  readonly since: number;
  phase: 'booting' | 'live' | 'disposing';
}
let rootClaim: RootClaim | undefined;
let rootClaims = 0;

const othersLive = (self?: RootClaim): boolean => (rootClaim !== undefined && rootClaim !== self) || open.size > 0;

/**
 * Loggers are cached by name for the whole process and keep the targets of the app that built them. Only the last
 * open app drops them, after its container is gone, so a logger its teardown created goes too.
 */
async function clearLoggersAfterLastApp(self?: RootClaim): Promise<void> {
  if (!othersLive(self)) {
    await Log.clearLoggers();
  }
}

interface BootAttempt {
  abandoned: boolean;
}

class BootAbandoned extends Error {
  public constructor() {
    super('createTestApp: boot was abandoned after its bootTimeout');
  }
}

const contractOf = (options: TestAppOptions): Promise<ContractTestingHandle | undefined> => (options.contractTesting ? installContractTesting(options.contractTesting) : Promise.resolve(undefined));

function configurationClass(options: TestAppOptions): Class<Configuration> {
  if (options.config && options.configuration) {
    throw new Error('createTestApp: pass either `config` or `configuration`, not both');
  }
  return options.configuration ?? configurationOf(options.config ?? {}, options.env);
}

async function boot(container: IContainer, options: TestAppOptions, attempt: BootAttempt, contract: ContractTestingHandle | undefined): Promise<Configuration> {
  // An abandoned boot must not touch root again; checked after every await.
  const alive = (): void => {
    if (attempt.abandoned) {
      throw new BootAbandoned();
    }
  };

  container.register(configurationClass(options)).as(Configuration, { replace: true });
  for (const schema of options.schemas ?? []) {
    container.register(schema).asValue(CONFIGURATION_SCHEMA.key);
  }
  await options.register?.(container);
  contract?.register(container);
  alive();

  if (options.bootstrap ?? true) {
    const bootstrappers = await container.resolve(Array.ofType(Bootstrapper));
    alive();
    for (const b of bootstrappers) {
      await b.bootstrap();
      alive();
    }
  }

  const configuration = await container.resolve(Configuration);
  alive();
  contract?.enable(configuration);
  for (const type of options.resolve ?? []) {
    await container.resolve(type as Class<unknown>);
    alive();
  }
  return configuration;
}

function strictSizeCheck(container: IContainer, before: number): void {
  if (process.env.SPINAJS_TEST_STRICT !== '1') return;
  const stats = container.getCacheStats();
  if (stats.size !== before) {
    throw new Error(`createTestApp: root cache has ${stats.size} entries after dispose, ${before} before: ${stats.entries.join(', ')}`);
  }
}

function describeClaim(claim: RootClaim): string {
  return `"${claim.name}" (${claim.phase}, started ${Date.now() - claim.since} ms ago)`;
}

function assertRootFree(): void {
  if (!rootClaim) return;
  const who = describeClaim(rootClaim);
  switch (rootClaim.phase) {
    case 'booting':
      throw new Error(
        `createTestApp: root app ${who} is still booting, so root is half-built; set its bootTimeout below the hook timeout, or fix what it waits for`,
      );
    case 'disposing':
      throw new Error(`createTestApp: root app ${who} is still being disposed; wait for its dispose() to finish`);
    default:
      // A second root app would share the first one's container and its cached Configuration.
      throw new Error(
        `createTestApp: a root app is already live: ${who}; dispose it first, or use scope 'child' for apps side by side`,
      );
  }
}

async function bootWithTimeout(container: IContainer, options: TestAppOptions, attempt: BootAttempt, claim: RootClaim, contract: ContractTestingHandle | undefined): Promise<Configuration> {
  const booting = boot(container, options, attempt, contract);
  const limit = options.bootTimeout ?? DEFAULT_BOOT_TIMEOUT;
  if (!Number.isFinite(limit) || limit <= 0) {
    return booting;
  }

  // The abandoned boot settles later; nobody awaits it any more.
  booting.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      attempt.abandoned = true;
      // Resolutions still in flight would block the restore; they are disposed when they finish instead of cached.
      container.Cache.abandonPending();
      reject(new Error(`createTestApp: root app ${describeClaim(claim)} did not finish booting within ${limit} ms; the boot was abandoned and root restored`));
    }, limit);
  });
  try {
    return await Promise.race([booting, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function createRootApp(options: TestAppOptions): Promise<TestApp> {
  assertRootFree();
  const container = DI.RootContainer;
  const sizeBefore = container.getCacheStats().size;
  const snapshot: ContainerSnapshot = container.snapshot();

  const claim: RootClaim = { name: options.name ?? `root app #${++rootClaims}`, since: Date.now(), phase: 'booting' };
  rootClaim = claim;
  const release = (): void => {
    if (rootClaim === claim) {
      rootClaim = undefined;
    }
  };

  const contract = await contractOf(options);
  let configuration: Configuration;
  try {
    configuration = await bootWithTimeout(container, options, { abandoned: false }, claim, contract);
  } catch (err) {
    claim.phase = 'disposing';
    try {
      await container.restore(snapshot).catch(() => undefined);
      await clearLoggersAfterLastApp(claim).catch(() => undefined);
    } finally {
      release();
    }
    throw err;
  }

  let disposed: Promise<void> | undefined;
  const app: TestApp = {
    container,
    config: configuration,
    contractViolations: contract?.violations.list ?? [],
    resolve: <T>(type: Class<T> | string) => Promise.resolve(container.resolve(type as Class<T>) as T | Promise<T>),
    dispose: async () => {
      if (!disposed) {
        claim.phase = 'disposing';
        open.delete(app);
        disposed = finishContractTesting(async () => {
          try {
            await container.restore(snapshot);
            await clearLoggersAfterLastApp(claim);
            strictSizeCheck(container, sizeBefore);
          } finally {
            release();
          }
        }, contract);
      }
      await disposed;
    },
  };
  open.add(app);
  claim.phase = 'live';
  return app;
}

/**
 * Code that calls `DI.resolve()` caches root-registered singletons in root, past a child's isolation, and a later root
 * app's snapshot would keep them. A root app or a sibling child may still use them, so only the last open app drops
 * them: uncached first, then disposed once each, latest first, with failures warned about, as a root restore does.
 */
async function dropRootSingletonsSince(before: ReadonlyMap<string, unknown[]>): Promise<void> {
  if (othersLive()) {
    return;
  }
  const cache = DI.RootContainer.Cache;
  await cache.settle(10);
  // an app created during the wait may already use root entries cached since `before`
  if (othersLive()) {
    return;
  }
  const dropped = cache.droppedSince(before);
  if (dropped.length === 0) {
    return;
  }
  const gone = new Set(dropped);
  const kept = [...cache.snapshotState()].map(([key, list]): [string, unknown[]] => [key, list.filter((value) => !gone.has(value))]);
  cache.restoreState(new Map(kept.filter(([, list]) => list.length > 0)));
  const errors: unknown[] = [];
  for (const value of dropped) {
    if (value instanceof Service) {
      await value.dispose().catch((err: unknown) => errors.push(err));
    }
  }
  if (errors.length > 0) {
    console.warn(`${errors.length} root services failed to dispose properly after the last child test app:`, errors);
  }
}

async function createChildApp(options: TestAppOptions): Promise<TestApp> {
  const rootBefore = DI.RootContainer.Cache.snapshotState();
  const container = DI.RootContainer.child({ isolateSingletons: true });

  const contract = await contractOf(options);
  let configuration: Configuration;
  try {
    configuration = await boot(container, options, { abandoned: false }, contract);
  } catch (err) {
    await container.dispose({ plainOwners: true }).catch(() => undefined);
    await dropRootSingletonsSince(rootBefore).catch(() => undefined);
    await clearLoggersAfterLastApp().catch(() => undefined);
    throw err;
  }

  let disposed: Promise<void> | undefined;
  const app: TestApp = {
    container,
    config: configuration,
    contractViolations: contract?.violations.list ?? [],
    resolve: <T>(type: Class<T> | string) => Promise.resolve(container.resolve(type as Class<T>) as T | Promise<T>),
    dispose: () =>
      (disposed ??= (() => {
        open.delete(app);
        return finishContractTesting(async () => {
          await container.dispose({ plainOwners: true });
          await dropRootSingletonsSince(rootBefore);
          await clearLoggersAfterLastApp();
        }, contract);
      })()),
  };
  open.add(app);
  return app;
}

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  return options.scope === 'child' ? createChildApp(options) : createRootApp(options);
}

/** Creates the app in beforeEach and disposes it in afterEach of the enclosing describe. */
export function useTestApp(options: TestAppOptions | (() => TestAppOptions) = {}): () => TestApp {
  let current: TestApp | undefined;

  beforeEach(async function (this: Mocha.Context) {
    const resolved = typeof options === 'function' ? options() : options;
    // A boot that outlives the hook would otherwise finish later as a live root app nobody owns.
    const hookTimeout = this.timeout();
    const bootTimeout = resolved.bootTimeout ?? (hookTimeout > 0 ? Math.floor(hookTimeout * 0.9) : undefined);
    current = await createTestApp({ ...resolved, bootTimeout });
  });

  afterEach(async () => {
    const app = current;
    current = undefined;
    await app?.dispose();
  });

  return () => {
    if (!current) {
      throw new Error('useTestApp: no app is live; call the getter inside a test or a beforeEach that runs after useTestApp');
    }
    return current;
  };
}

/** Disposes every app created by createTestApp that has not been disposed yet, then rethrows the first dispose error. */
export async function disposeTestApps(): Promise<void> {
  const errors: unknown[] = [];
  for (const app of [...open].reverse()) {
    await app.dispose().catch((err: unknown) => errors.push(err));
  }
  if (errors.length > 0) {
    throw errors[0];
  }
}
