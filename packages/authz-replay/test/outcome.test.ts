import 'mocha';
import { expect } from 'chai';
import { AuthzConfigError } from '@spinajs/authz';
import type { ReplayReport } from '@spinajs/authz';
import { verdictOf } from '@spinajs/replay';

import { AuthzReplayDetail, authzReportOf, outcomeOf } from '../src/outcome.js';

const P = 'p'.repeat(64);
const DECISION: ReplayReport['decision'] = { id: 'd', at: '2026-11-17T12:00:00.000Z', domain: 'root', principal: 'user:u1', permission: 'doc:edit', resource: { type: 'doc', id: 'd1' }, allowed: true, cached: false, policyHash: P, modelVersions: {}, inputsHash: 'h' };

function report(over: Partial<ReplayReport>): ReplayReport {
  return {
    decision: DECISION,
    currentPolicy: false,
    replay: 'faithful',
    outcome: { recorded: 'allow', replayed: 'allow' },
    inputsHash: { recorded: 'h', replayed: null },
    missing: [],
    divergence: [],
    tree: null,
    reads: [{ kind: 'tuple', key: 'k', origin: 'history', seq: 2 }],
    limits: { changes: 3, maxChanges: 50_000, keys: 1, durationMs: 4 },
    ...over,
  };
}

/** What AuthzDecisionReplay answers for lane L's report: the generic verdict of its outcome, mapped back. */
function roundTrip(r: ReplayReport): ReplayReport {
  const outcome = outcomeOf(r);
  expect(outcome.tree).to.be.instanceOf(AuthzReplayDetail);
  return authzReportOf(verdictOf(r.outcome.recorded, outcome), r);
}

describe('the outcome of an authz replay', () => {
  it('keeps a faithful report with either evidence', () => {
    for (const r of [report({ evidence: 'outcome' }), report({ evidence: 'inputs-hash', inputsHash: { recorded: 'h', replayed: 'h' } })]) expect(roundTrip(r)).to.deep.equal(r);
  });

  it('keeps an outcome divergence and marks a cached recorded outcome as lane L does', () => {
    for (const cached of [false, true]) {
      const r = report({ replay: 'divergent', decision: { ...DECISION, cached }, outcome: { recorded: 'allow', replayed: 'deny' }, divergence: [{ part: 'outcome', recorded: cached ? 'allow (cached)' : 'allow', replayed: 'deny' }] });
      expect(roundTrip(r)).to.deep.equal(r);
    }
  });

  it('turns a policy hash mismatch into rule 3 and back', () => {
    const r = report({ replay: 'divergent', outcome: { recorded: 'allow', replayed: null }, divergence: [{ part: 'policy-hash', recorded: P, replayed: 'q'.repeat(64) }], reads: [] });
    expect(outcomeOf(r).divergences).to.deep.equal([{ part: 'artifact-hash', key: 'authz-policy', recorded: P, replayed: 'q'.repeat(64) }]);
    expect(roundTrip(r)).to.deep.equal(r);
  });

  it('keeps the inputs hash and captured state divergences of a determined outcome', () => {
    const r = report({ replay: 'divergent', divergence: [{ part: 'inputs-hash', recorded: 'h', replayed: 'x' }, { part: 'captured-state', key: 'org:o1#plan', recorded: '"gold"', replayed: '"free"' }] });
    expect(roundTrip(r)).to.deep.equal(r);
  });

  it('names a missing policy version as an artifact in the generic report and as lane L does in the authz one', () => {
    const r = report({ replay: 'unreplayable', outcome: { recorded: 'allow', replayed: null }, missing: [{ input: 'policy_version', key: P, reason: 'no policy version is stored under the hash' }], reads: [] });
    const outcome = outcomeOf(r);
    expect(outcome.missing).to.deep.equal([{ input: 'artifact:authz-policy', key: P, reason: 'no policy version is stored under the hash' }]);
    expect(verdictOf('allow', outcome).replay).to.equal('unreplayable');
    expect(roundTrip(r)).to.deep.equal(r);
  });

  it('keeps every gap of an unreplayable report', () => {
    const r = report({ replay: 'unreplayable', outcome: { recorded: 'allow', replayed: 'unknown' }, missing: [{ input: 'tuple', key: 'k', reason: 'the tuple history starts at 2026-11-17T11:59:59.000Z' }, { input: 'opaque', key: 'x', reason: 'the IR cannot see it' }] });
    expect(roundTrip(r)).to.deep.equal(r);
  });

  it('refuses a divergence an authz report cannot name', () => {
    expect(() => authzReportOf({ replay: 'divergent', missing: [], divergences: [{ part: 'price', recorded: '1', replayed: '2' }] }, report({}))).to.throw(AuthzConfigError, /part "price"/);
  });

  it('refuses a report the generic rules would answer with another verdict, instead of passing it on as faithful', () => {
    expect(() => outcomeOf(report({ replay: 'divergent', divergence: [] }))).to.throw(AuthzConfigError, /answered divergent, which the generic rules would report as faithful/);
    expect(() => outcomeOf(report({ replay: 'divergent', divergence: [{ part: 'outcome', recorded: 'allow', replayed: 'allow' }] }))).to.throw(AuthzConfigError, /would report as faithful/);
  });
});
