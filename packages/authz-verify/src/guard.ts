import type { PolicyIR } from '@spinajs/authz-ir';

import { describeAssertion, verifyAssertion } from './assertions.js';
import type { Assertion, AssertionSet, VerifyOptions } from './assertions.js';
import { describeCounterexample } from './format.js';
import { releaseSolver } from './smt/solve.js';
import type { Counterexample, Verdict } from './verdict.js';

export interface GuardOptions extends VerifyOptions {
  readonly onUndecided?: 'reject' | 'allow';
  readonly timeoutMs?: number;
}

export interface GuardRefusal {
  readonly code: 'AZV001' | 'AZV003' | 'AZV005' | 'AZV090';
  readonly assertion: string;
  readonly message: string;
  readonly counterexample?: Counterexample;
}

export interface UndecidedAssertion {
  readonly assertion: string;
  readonly was: Verdict['result'];
  /** Why it is not decided after the write, when that is known: AZV006 names a permission or type the policy does not have (a typo, or a permission no policy permits yet), AZV090 no solver. */
  readonly code?: 'AZV006' | 'AZV090';
}

export interface GuardOutcome {
  readonly refusal?: GuardRefusal;
  readonly preexisting: string[];
  readonly undecided: UndecidedAssertion[];
}

const DEFAULT_TIMEOUT_MS = 10_000;

interface Timed {
  readonly verdict: Verdict;
  /** `unknown` because the time ran out, which says nothing about whether the engines can decide. */
  readonly late: boolean;
}

/**
 * `run()`, or an `unknown` verdict when it takes longer than `ms`. A search cannot be cancelled, so the solver's
 * threads are stopped before this returns: the next verdict loads the solver again instead of waiting behind it.
 */
async function within(ms: number, run: () => Promise<Verdict>): Promise<Timed> {
  const work = run();
  // The loser of the race can still reject after the answer was given.
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  let verdict: Verdict | undefined;
  try {
    verdict = await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
  if (verdict !== undefined) return { verdict, late: false };
  await releaseSolver();
  return { verdict: { result: 'unknown', engine: 'bounded', opaque: [], message: `not decided within ${ms} ms` }, late: true };
}

function refusalOf(label: string, was: Timed, head: Timed, onUndecided: 'reject' | 'allow'): GuardRefusal | undefined {
  const now = head.verdict;
  // A misspelt holder is unknown before and after every write and would silently switch its assertion off. A permission
  // the policy binds to nothing (AZV006) does not refuse: ABAC binds only permissions some policy permits.
  if (now.code === 'AZV005') return { code: 'AZV005', assertion: label, message: `${label} names a holder the policy does not have after this write: ${now.message ?? ''}` };
  if (now.result === 'violated') {
    // A base verdict cut short is not 'violated', so the violation is not taken for a pre-existing one.
    if (was.verdict.result === 'violated') return undefined;
    const cx = now.counterexample;
    return { code: 'AZV001', assertion: label, message: `${label} violated${cx === undefined ? '' : `: ${describeCounterexample(cx)}`}`, ...(cx === undefined ? {} : { counterexample: cx }) };
  }
  if (onUndecided === 'allow') return undefined;
  // Cut short, not undecidable: with time it could be a violation, whatever the base verdict says.
  if (head.late) return { code: 'AZV003', assertion: label, message: `${label} ran out of time after this write, so it is not known whether the write breaks it: ${now.message ?? 'no answer in time'}` };
  // Passing here would let a slow solver wave a write through as "undecided before too".
  if (was.late) return { code: 'AZV003', assertion: label, message: `${label} is not decided after this write, and whether it was decided before it could not be told: ${was.verdict.message ?? 'no answer in time'}` };
  if (was.verdict.result === 'unknown') return undefined;
  return { code: now.code === 'AZV090' ? 'AZV090' : 'AZV003', assertion: label, message: `${label} was decided before this write and is not decided after it: ${now.message ?? 'outside both engines'}` };
}

const undecidedCode = (v: Verdict): Pick<UndecidedAssertion, 'code'> => (v.code === 'AZV006' || v.code === 'AZV090' ? { code: v.code } : {});

/** The admin-write guard's verdict on one policy change (Bet 6 V5): what the change breaks, never what was broken or undecided before it. */
export async function judgePolicyChange(before: PolicyIR, after: PolicyIR, set: AssertionSet, options: GuardOptions = {}): Promise<GuardOutcome> {
  const ms = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const verdict = (ir: PolicyIR, a: Assertion): Promise<Timed> => within(ms, () => verifyAssertion(ir, a, options));
  const preexisting: string[] = [];
  const undecided: UndecidedAssertion[] = [];
  for (const assertion of set.assertions) {
    const head = await verdict(after, assertion);
    if (head.verdict.result === 'holds') continue;
    const label = describeAssertion(assertion);
    const was = await verdict(before, assertion);
    const refusal = refusalOf(label, was, head, options.onUndecided ?? 'reject');
    if (refusal !== undefined) return { refusal, preexisting, undecided };
    if (head.verdict.result === 'violated') preexisting.push(label);
    else undecided.push({ assertion: label, was: was.verdict.result, ...undecidedCode(head.verdict) });
  }
  return { preexisting, undecided };
}
