import type { FakeClock } from '../fakes/clock.js';
import { DEFAULT_CASE_TIMEOUT_MS, PendingCase, bddOf, runCase } from '../behaviour/runner.js';
import type { BddApi, TestThis } from '../behaviour/types.js';

const T0 = Date.parse('2026-06-01T10:00:00.000Z');

/** `seconds` after a fixed moment, for the stores that take every time as an argument. */
export const at = (seconds: number): Date => new Date(T0 + seconds * 1000);

export interface ConformanceOptions {
  readonly bdd?: BddApi;
  readonly timeoutMs?: number;
}

/** Writes the reason into the title of the running case and skips it, so a check that cannot run never passes. */
export type MarkPending = (reason: string) => never;

export type ConformanceCase<T> = (subject: T, clock: FakeClock, pending: MarkPending) => Promise<void>;

/**
 * One `describe`; `kase` registers a case that runs on a fresh subject from `make` and a fresh clock, within its own
 * deadline. The subject's optional `dispose` and the clock's `uninstall` run once however the case ends, and a dispose
 * error never hides the error of the case.
 */
export function conformanceSuite<T extends object>(
  name: string,
  make: (k: { clock: FakeClock }) => T | Promise<T>,
  opts: ConformanceOptions,
  fakeDate: boolean,
  define: (kase: (title: string, body: ConformanceCase<T>, timeoutMs?: number) => void) => void,
): void {
  const bdd = bddOf(opts.bdd);
  const pending: MarkPending = (reason) => {
    throw new PendingCase(reason);
  };
  const run = (t: TestThis, title: string, body: ConformanceCase<T>, timeoutMs: number): Promise<void> =>
    runCase<T & { dispose?(): Promise<void> }>(
      t,
      { name: `${name}: ${title}`, timeoutMs, fakeDate },
      async (clock) => make({ clock }),
      (subject, clock) => body(subject, clock, pending),
    );

  bdd.describe(name, () =>
    define((title, body, timeoutMs = opts.timeoutMs ?? DEFAULT_CASE_TIMEOUT_MS) =>
      bdd.it(title, async function (this: TestThis) {
        await run(this, title, body, timeoutMs);
      }),
    ),
  );
}
