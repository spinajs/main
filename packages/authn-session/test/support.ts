import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { TenantContext } from '@spinajs/principal';
import { SessionExpirationProvider, SessionProvider } from '../src/contracts.js';
import type { ISession } from '../src/contracts.js';
import { AbsoluteExpiration, MemorySessionStore, SlidingCappedExpiration, SlidingExpiration } from '../src/index.js';
import { DateTime } from 'luxon';

let overrides: Record<string, unknown> = {};
let registered = false;

/** Config for authn-session tests: the schema defaults plus per-test overrides, with a silent logger. */
export class SessionTestConfiguration extends FrameworkConfiguration {
  // The file sources would load the config of every installed @spinajs package.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): IConfigLike {
    const config: IConfigLike = {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      // MemorySessionStore refuses a process that names no env.
      authn: { session: { allowMemoryStore: true } },
    };
    merge(config, structuredClone(overrides));
    return config;
  }
}

/** Six ways to end up with an invalid DateTime. */
export const UNREADABLE_INSTANTS: [string, DateTime][] = [
  ['unparsable ISO text', DateTime.fromISO('not a date')],
  ['DateTime.invalid', DateTime.invalid('test')],
  ['millis past the Date range', DateTime.fromMillis(8.64e15 + 1)],
  ['NaN millis', DateTime.fromMillis(NaN)],
  ['epoch seconds past the Date range', DateTime.fromSeconds(1e13)],
  ['arithmetic on an invalid instant', DateTime.invalid('test').plus({ minutes: 30 })],
];

/** The memory store, with what other requests do between the read and the write of the next rounds of `touch`. */
export class RacedStore extends MemorySessionStore {
  public writes = 0;

  public beforeWrite: (() => Promise<unknown>)[] = [];

  protected override renewStored<R extends { session: ISession }>(view: ISession, only: string | undefined, read: () => Promise<R | null>, write: (stored: R, next: ISession) => Promise<boolean>): Promise<boolean> {
    return super.renewStored(view, only, read, async (stored, next) => {
      await this.beforeWrite.shift()?.();
      const written = await write(stored, next);
      if (written) {
        this.writes++;
      }
      return written;
    });
  }
}

let tenant: string | undefined;

DI.register(
  class extends TenantContext {
    public current(): string | undefined {
      return tenant;
    }
  },
).as(TenantContext);

/** Runs `fn` in the scope of a tenant, `'*'` across all of them. One at a time. */
export async function inScope<T>(id: string, fn: () => Promise<T>): Promise<T> {
  tenant = id;
  try {
    return await fn();
  } finally {
    tenant = undefined;
  }
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function merge(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(source)) {
    if (isPlain(v) && isPlain(target[k])) {
      merge(target[k] as Record<string, unknown>, v);
    } else {
      target[k] = v;
    }
  }
}

/** Types this package's tests resolve; uncached between cases instead of a blanket DI.clearCache(). */
export const OWNED_TYPES = [Configuration, SessionProvider, MemorySessionStore, RacedStore, SessionExpirationProvider, AbsoluteExpiration, SlidingExpiration, SlidingCappedExpiration];

export function uncacheOwned(extra: unknown[] = []): void {
  for (const t of [...OWNED_TYPES, SessionTestConfiguration, ...extra]) {
    DI.uncache(t as never);
  }
}

/** Registers the test configuration with the given overrides and resolves it fresh. */
export async function withSessionConfig(config: Record<string, unknown>, extra: unknown[] = []): Promise<void> {
  overrides = config;
  uncacheOwned(extra);
  if (!registered) {
    DI.register(SessionTestConfiguration).as(Configuration);
    registered = true;
  }
  await DI.resolve(Configuration);
}
