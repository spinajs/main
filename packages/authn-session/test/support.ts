import type { Class } from '@spinajs/di';
import type { AuthnFacts, IdentityRef, SessionHandle } from '@spinajs/authn/contracts';
import { FakeClock } from '@spinajs/authn-testing';
import { TenantContext } from '@spinajs/principal';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { DateTime } from 'luxon';
import { DefaultSessionIssuer, MemorySessionStore, SessionProvider, storageKeyOf } from '../src/index.js';
import type { ISession } from '../src/index.js';

export const MIN = 60_000;

export const alice: IdentityRef = { type: 'user', id: 'alice' };
export const bob: IdentityRef = { type: 'user', id: 'bob' };
export const carol: IdentityRef = { type: 'user', id: 'carol' };

export const facts = (over: Partial<AuthnFacts> = {}): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), ...over });

/** An app with `session` over the schema defaults of `authn.session`; `stores` can be named as its `service`. The app before it is disposed. */
export async function bootSession(session: Record<string, unknown> = {}, ...stores: Class<SessionProvider>[]): Promise<TestApp> {
  await disposeTestApps();
  return createTestApp({
    bootstrap: false,
    config: {
      authn: { session },
      logger: { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: '*', level: 'trace', target: 'Memory' }] },
    },
    register: (container) => {
      container.register(TestTenantContext).as(TenantContext);
      stores.forEach((store) => container.register(store).as(SessionProvider));
    },
  });
}

/** The issuer over an empty MemorySessionStore, in an app of its own. */
export async function bootIssuer(session: Record<string, unknown> = {}): Promise<{ issuer: DefaultSessionIssuer; store: MemorySessionStore }> {
  const app = await bootSession(session);
  return { issuer: await app.resolve(DefaultSessionIssuer), store: await app.resolve(MemorySessionStore) };
}

/** For each test of the enclosing `describe` a clock that stands still until the test moves it. It is put back before the apps are disposed. */
export function useFakeClock(): FakeClock {
  const clock = new FakeClock();
  beforeEach(() => {
    clock.set(new Date());
    clock.install();
  });
  afterEach(async () => {
    clock.uninstall();
    await disposeTestApps();
  });
  return clock;
}

/** The rows as the store holds them, expired ones included. */
export const rowsOf = (store: MemorySessionStore): Map<string, ISession> => (store as unknown as { Sessions: Map<string, ISession> }).Sessions;

export const rowOf = (store: MemorySessionStore, h: SessionHandle): ISession | undefined => rowsOf(store).get(storageKeyOf(h.id));

/** Runs `action` once, right before the store's next write (save or touch): what another request does between the issuer's read and write. */
export function beforeNextWrite(store: MemorySessionStore, action: () => Promise<unknown>): void {
  const s = store as unknown as Record<'save' | 'touch', (...args: unknown[]) => Promise<unknown>>;
  const originals = { save: s.save, touch: s.touch };
  let fired = false;
  for (const name of ['save', 'touch'] as const) {
    s[name] = async (...args: unknown[]) => {
      if (!fired) {
        fired = true;
        s.save = originals.save;
        s.touch = originals.touch;
        await action();
      }
      return originals[name].apply(store, args);
    };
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

class TestTenantContext extends TenantContext {
  public current(): string | undefined {
    return tenant;
  }
}

/** Runs `fn` in the scope of a tenant, `'*'` across all of them. One at a time. */
export async function inScope<T>(id: string, fn: () => Promise<T>): Promise<T> {
  tenant = id;
  try {
    return await fn();
  } finally {
    tenant = undefined;
  }
}
