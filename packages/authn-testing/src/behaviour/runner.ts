import { AssertionError } from 'node:assert';
import { errorMessage } from '@spinajs/exceptions';
import { withTimeout } from '@spinajs/util';
import { FakeClock } from '../fakes/clock.js';
import type { Harness, Need } from '../harness/ports.js';
import { CookieJar } from '../helpers/cookies.js';
import type { AuthnCase, AuthnRule, BddApi, Facet, HarnessFactory, HarnessWith, RuleId, RunOptions, TestThis } from './types.js';

export const DEFAULT_CASE_TIMEOUT_MS = 10_000;
/** How long the `dispose` of a case may take. */
export const CLEANUP_TIMEOUT_MS = 5_000;
/** Mocha's timeout exceeds the kit's own deadline by this much, so the kit's error and cleanup come first. */
export const MOCHA_SLACK_MS = CLEANUP_TIMEOUT_MS + 2_000;

export interface PlannedCase {
  readonly rule: AuthnRule;
  readonly kase: AuthnCase;
  /** The facet or its rule is claimed: missing needs fail instead of going pending. */
  readonly claimed: boolean;
}

export type CaseStatus = 'passed' | 'pending' | 'failed';

export interface CaseResult {
  readonly status: CaseStatus;
  /** The it title after the run (pending cases carry the missing needs). */
  readonly title: string;
  readonly error?: unknown;
}

export const bddOf = (bdd?: BddApi): BddApi => bdd ?? (globalThis as unknown as BddApi);

/** Marks the running case pending: the reason goes into its title, then `skip()`. Never a silent pass. */
export function markPending(t: TestThis, reason: string): void {
  if (t.test) {
    t.test.title += ` [pending: ${reason}]`;
  }
  t.skip();
}

/** Thrown by a case that cannot run: it ends pending with this message as the reason. */
export class PendingCase extends Error {}

/**
 * A failure of the body stays the error of the case (mocha keeps its diff), with the cleanup error attached as
 * `cleanupError` and printed; without one, the cleanup error fails the case.
 */
function withCleanupError(primary: unknown, cleanupError: unknown, name: string): unknown {
  if (primary instanceof Error && Object.isExtensible(primary)) {
    (primary as Error & { cleanupError?: unknown }).cleanupError = cleanupError;
    console.error(`authn-testing: cleanup after the failed ${name} also failed:`, cleanupError);
    return primary;
  }
  const head = primary === undefined ? 'cleanup failed' : `${errorMessage(primary)} (and cleanup failed)`;
  return new AggregateError(primary === undefined ? [cleanupError] : [primary, cleanupError], `${head}: ${errorMessage(cleanupError)}`);
}

const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> => withTimeout(p, ms, () => new Error(`${what} exceeded ${ms} ms`));

interface CaseRun {
  readonly name: string;
  readonly timeoutMs: number;
  readonly clockStart?: Date;
  readonly fakeDate?: boolean;
}

/**
 * The body of a mocha `it` (`t` is mocha's `this`): a fresh clock, then `make` and `body` within the kit's own deadline.
 * The subject is disposed and the clock uninstalled once, however the case ends. A `PendingCase` skips it.
 */
export async function runCase<S extends { dispose?(): Promise<void> }>(t: TestThis, run: CaseRun, make: (clock: FakeClock) => Promise<S>, body: (subject: S, clock: FakeClock) => Promise<void>): Promise<void> {
  t.timeout(run.timeoutMs + MOCHA_SLACK_MS);
  const clock = new FakeClock(run.clockStart);
  if (run.fakeDate !== false) {
    clock.install();
  }

  let subject: S | undefined;
  const makeAndRun = async (): Promise<void> => {
    subject = await make(clock);
    await body(subject, clock);
  };
  let failure: { readonly error: unknown } | undefined;
  try {
    await within(makeAndRun(), run.timeoutMs, run.name);
  } catch (error) {
    failure = { error };
  }

  let cleanup: { readonly error: unknown } | undefined;
  try {
    if (subject?.dispose) {
      await within(subject.dispose(), CLEANUP_TIMEOUT_MS, 'dispose');
    }
  } catch (error) {
    cleanup = { error };
  }
  clock.uninstall();

  const skip = failure?.error instanceof PendingCase ? failure.error : undefined;
  if (cleanup) {
    throw withCleanupError(skip ? undefined : failure?.error, cleanup.error, run.name);
  }
  if (skip) {
    // Only now: mocha ignores every error thrown after skip().
    return markPending(t, skip.message);
  }
  if (failure) {
    throw failure.error;
  }
}

/** Validation (synchronous, before any registration) and facet filtering. */
export function planCasesIn(rules: ReadonlyMap<RuleId, AuthnRule>, ids: readonly RuleId[], opts: RunOptions = {}): PlannedCase[] {
  const seen = new Set<string>();
  for (const id of ids) {
    if (!rules.has(id)) {
      throw new Error(`unknown rule id ${String(id)}`);
    }
    if (seen.has(id)) {
      throw new Error(`duplicate rule id ${id}`);
    }
    seen.add(id);
  }
  const inScope = (x: string): boolean => {
    if (seen.has(x)) {
      return true;
    }
    const [id, kind] = x.split('/');
    const rule = rules.get(id as RuleId);
    if (!seen.has(id) || !rule || kind === undefined) {
      return false;
    }
    return rule.cases.some((c) => c.facet === x);
  };
  for (const x of [...(opts.claim ?? []), ...(opts.facets ?? [])]) {
    if (!inScope(x)) {
      throw new Error(`claim/facet not in the requested rules: ${x}`);
    }
  }
  const claim = new Set<string>(opts.claim ?? []);
  const facets = opts.facets ? new Set<Facet>(opts.facets) : null;
  return ids.flatMap((id) => {
    const rule = rules.get(id)!;
    return rule.cases.filter((c) => !facets || facets.has(c.facet)).map((kase) => ({ rule, kase, claimed: claim.has(kase.facet) || claim.has(id) }));
  });
}

const isUnsupportedConfig = (e: unknown): e is { keys: readonly string[] } => e instanceof Error && e.name === 'UnsupportedConfig' && Array.isArray((e as { keys?: unknown }).keys);

function resolves(h: Harness, need: Need, clock: FakeClock): boolean {
  if (need === 'fakeDate') {
    return clock.installed;
  }
  if (need === 'mfa.recovery') {
    return typeof h.mfa?.step.verifyRecovery === 'function' && typeof h.mfa?.step.regenerateRecoveryCodes === 'function';
  }
  if (need.startsWith('http.routes.')) {
    const route = need.slice('http.routes.'.length) as keyof NonNullable<Harness['http']>['routes'];
    return typeof h.http?.routes[route] === 'function';
  }
  return h[need as keyof Harness] != null;
}

/** Runs one case as the body of a mocha `it` (`t` is mocha's `this`): factory, needs, run. Missing needs skip it, or fail it when claimed. */
export async function executeCase(p: PlannedCase, factory: HarnessFactory, opts: RunOptions, t: TestThis): Promise<void> {
  const kase = p.kase;
  const config = kase.config ?? {};
  const missing = (needs: readonly string[]): Error => (p.claimed ? new AssertionError({ message: `claimed facet ${kase.facet} misses: ${needs.join(', ')}` }) : new PendingCase(`missing ${needs.join(', ')}`));
  const make = async (clock: FakeClock): Promise<Harness> => {
    try {
      return await factory({ rule: p.rule.id, facet: kase.facet, caseName: kase.name, clock, config });
    } catch (e) {
      throw isUnsupportedConfig(e) ? missing(e.keys.map((key) => `config:${key}`)) : e;
    }
  };
  const timeoutMs = Math.max(kase.timeoutMs ?? 0, opts.timeoutMs ?? 0) || DEFAULT_CASE_TIMEOUT_MS;

  await runCase(t, { name: kase.name, timeoutMs, clockStart: opts.clockStart, fakeDate: opts.fakeDate }, make, async (h, clock) => {
    const absent = kase.needs.filter((n) => !resolves(h, n, clock));
    if (absent.length > 0) {
      throw missing(absent);
    }
    await kase.run(h as HarnessWith<Need>, { clock, ctx: (over) => clock.ctx(over), config, jar: () => new CookieJar() });
  });
}

const SKIP = Symbol('authn-testing skip');

/** Runs one planned case outside mocha and reports its status; for mutation checks and the kit's own tests. */
export async function settleCase(p: PlannedCase, factory: HarnessFactory, opts: RunOptions = {}): Promise<CaseResult> {
  const test = { title: p.kase.name };
  const t: TestThis = {
    test,
    timeout: () => undefined,
    skip: () => {
      throw SKIP;
    },
  };
  try {
    await executeCase(p, factory, opts, t);
    return { status: 'passed', title: test.title };
  } catch (error) {
    return error === SKIP ? { status: 'pending', title: test.title } : { status: 'failed', title: test.title, error };
  }
}

/** runAuthnBehaviour over an explicit rule registry. */
export function runBehaviourIn(rules: ReadonlyMap<RuleId, AuthnRule>, ids: readonly RuleId[], factory: HarnessFactory, opts: RunOptions = {}): void {
  const planned = planCasesIn(rules, ids, opts);
  const bdd = bddOf(opts.bdd);
  bdd.describe(opts.title ?? 'authn behaviour', () => {
    for (const id of ids) {
      const rule = rules.get(id)!;
      const mine = planned.filter((p) => p.rule.id === id);
      if (mine.length === 0) {
        continue;
      }
      bdd.describe(`${id} ${rule.title}`, () => {
        for (const p of mine) {
          bdd.it(p.kase.name, async function (this: TestThis) {
            await executeCase(p, factory, opts, this);
          });
        }
      });
    }
  });
}
