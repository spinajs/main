import { AuthzConfigError } from '@spinajs/authz';
import type { ReplayDivergence, ReplayMissing, ReplayReport } from '@spinajs/authz';
import { verdictOf } from '@spinajs/replay';
import type { ReplayDivergence as DomainDivergence, ReplayMissing as DomainMissing, ReplayOutcome, ReplayReport as DomainReport } from '@spinajs/replay';

import { AUTHZ_POLICY_ARTIFACT } from './names.js';

/** Lane L's report of one replay, carried in `ReplayOutcome.tree` to `AuthzDecisionReplay`: the generic report has no member for most of it. */
export class AuthzReplayDetail {
  constructor(readonly report: ReplayReport) {}
}

const POLICY_INPUT = 'policy_version';
const ARTIFACT_INPUT = `artifact:${AUTHZ_POLICY_ARTIFACT}`;
const PARTS = ['outcome', 'inputs-hash', 'policy-hash', 'captured-state'] as const satisfies readonly ReplayDivergence['part'][];

const toDomain = (m: ReplayMissing): DomainMissing => (m.input === POLICY_INPUT ? { ...m, input: ARTIFACT_INPUT } : m);
const fromDomain = (m: DomainMissing): ReplayMissing => (m.input === ARTIFACT_INPUT ? { ...m, input: POLICY_INPUT } : m);

/**
 * Lane L's report as the answer of a replayer, so that the rules of `verdictOf` give lane L's verdict: a policy hash
 * mismatch is rule 3, an outcome divergence is the replayed outcome itself, and every other divergence comes with the
 * recorded outcome, so rules 4 and 5 pass it on to rule 6.
 */
export function outcomeOf(report: ReplayReport): ReplayOutcome {
  const outcome = mapped(report);
  // Two verdict engines: a report of a shape this mapping does not know must fail here, never leave under another verdict.
  const generic = verdictOf(report.outcome.recorded, outcome).replay;
  if (generic !== report.replay) throw new AuthzConfigError(`authz-replay: the replay answered ${report.replay}, which the generic rules would report as ${generic}`);
  return outcome;
}

function mapped(report: ReplayReport): ReplayOutcome {
  const tree = new AuthzReplayDetail(report);
  const { recorded, replayed } = report.outcome;
  if (report.replay === 'unreplayable') return { outcome: 'unknown', missing: report.missing.map(toDomain), divergences: [], tree };
  if (report.replay === 'faithful') return { outcome: recorded, missing: [], divergences: [], evidence: report.evidence ?? 'outcome', tree };
  const policy = report.divergence.find((d) => d.part === 'policy-hash');
  if (policy !== undefined) return { outcome: 'unknown', missing: [], divergences: [{ part: 'artifact-hash', key: AUTHZ_POLICY_ARTIFACT, recorded: policy.recorded, replayed: policy.replayed }], tree };
  if (report.divergence.some((d) => d.part === 'outcome')) return { outcome: replayed, missing: [], divergences: [], tree };
  return { outcome: recorded, missing: [], divergences: report.divergence, tree };
}

function fromDomainDivergence(d: DomainDivergence, cached: boolean): ReplayDivergence {
  if (d.part === 'artifact-hash') return { part: 'policy-hash', recorded: d.recorded, replayed: d.replayed };
  // verdictOf writes the recorded outcome bare; lane L marks one the engine answered from its cache.
  if (d.part === 'outcome') return { ...d, part: 'outcome', recorded: cached ? `${d.recorded} (cached)` : d.recorded };
  const part = PARTS.find((p) => p === d.part);
  if (part === undefined) throw new AuthzConfigError(`authz-replay: the replay reported a divergence of part ${JSON.stringify(d.part)}, which an authz report cannot name`);
  return { ...d, part };
}

/** Lane L's report of the same replay, under the generic verdict. */
export function authzReportOf(verdict: Pick<DomainReport, 'replay' | 'evidence' | 'missing' | 'divergences'>, report: ReplayReport): ReplayReport {
  const { replay: _replay, evidence: _evidence, missing: _missing, divergence: _divergence, ...rest } = report;
  return {
    ...rest,
    replay: verdict.replay,
    ...(verdict.evidence === undefined ? {} : { evidence: verdict.evidence }),
    missing: verdict.missing.map(fromDomain),
    divergence: verdict.divergences.map((d) => fromDomainDivergence(d, report.decision.cached)),
  };
}
