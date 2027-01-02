import type { FakeClock } from '../fakes/clock.js';
import { DEFAULT_CASE_TIMEOUT_MS, MOCHA_SLACK_MS, bddOf, cleanUp, markPending, startCaseClock, withCleanupErrors, withDeadline } from '../behaviour/runner.js';
import type { BddApi, TestThis } from '../behaviour/types.js';

export { bddOf };

const T0 = Date.parse('2026-06-01T10:00:00.000Z');

/** `seconds` after a fixed moment, for the stores that take every time as an argument. */
export const at = (seconds: number): Date => new Date(T0 + seconds * 1000);

// What pending() threw, so withSubject can tell a skip from a failure.
const skips = new Set<unknown>();

/** Marks the running case pending in its title, then skips it, so a case never passes silently. */
export function pending(t: TestThis, reason: string): never {
  try {
    markPending(t, reason);
    return t.skip();
  } catch (e) {
    skips.add(e);
    throw e;
  }
}

/** Sets mocha's timeout above the case deadline (as executeCase does) and returns the deadline. */
export function caseTimeout(t: TestThis, timeoutMs: number = DEFAULT_CASE_TIMEOUT_MS): number {
  t.timeout(timeoutMs + MOCHA_SLACK_MS);
  return timeoutMs;
}

/**
 * Fresh subject and clock per case, bounded by its own deadline; dispose and uninstall run once on every exit path,
 * and a dispose error never hides the case's own.
 */
export async function withSubject<S extends { dispose?(): Promise<void> }>(make: (k: { clock: FakeClock }) => S | Promise<S>, fakeDate: boolean | undefined, body: (subject: S, clock: FakeClock) => Promise<void>, opts: { timeoutMs?: number; name?: string } = {}): Promise<void> {
  const clock = startCaseClock(undefined, fakeDate);
  let subject: S | undefined;
  let primary: unknown;
  let failed = false;
  try {
    await withDeadline(
      (async () => {
        subject = await make({ clock });
        await body(subject, clock);
      })(),
      opts.timeoutMs ?? DEFAULT_CASE_TIMEOUT_MS,
      opts.name ?? 'case',
    );
  } catch (e) {
    failed = !skips.delete(e);
    primary = e;
    throw e;
  } finally {
    const cleanup = await cleanUp([['dispose', subject?.dispose ? () => subject!.dispose!() : undefined]]);
    clock.uninstall();
    if (cleanup.length > 0) {
      // eslint-disable-next-line no-unsafe-finally
      throw withCleanupErrors(failed ? primary : undefined, cleanup, opts.name);
    }
  }
}

export interface ConformanceOptions {
  readonly bdd?: BddApi;
  readonly timeoutMs?: number;
}

/** One `describe`; `kase` registers a case that runs on a fresh subject from `make`, whose optional `dispose` runs after it. */
export function conformanceSuite<T extends object>(
  name: string,
  make: (k: { clock: FakeClock }) => Promise<T>,
  opts: ConformanceOptions,
  fakeDate: boolean,
  define: (kase: (title: string, body: (subject: T, clock: FakeClock) => Promise<void>) => void) => void,
): void {
  const bdd = bddOf(opts.bdd);
  const subjectOf = async (k: { clock: FakeClock }) => {
    const subject = await make(k);
    return { subject, dispose: async () => (subject as { dispose?(): Promise<void> }).dispose?.() };
  };
  const register = (title: string, body: (subject: T, clock: FakeClock) => Promise<void>): void =>
    bdd.it(title, async function (this: TestThis) {
      const timeoutMs = caseTimeout(this, opts.timeoutMs);
      await withSubject(subjectOf, fakeDate, ({ subject }, clock) => body(subject, clock), { timeoutMs, name: `${name}: ${title}` });
    });
  bdd.describe(name, () => define(register));
}
