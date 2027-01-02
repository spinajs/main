import { expect } from 'chai';

import { DecisionLogTap, SYSTEM, TRUE, runWithPrincipal } from '@spinajs/authz';
import type { DecisionRecord, PolicyHashSource, Principal, ReplayReport, ResourceRef } from '@spinajs/authz';
import { canonicalize, policyHash } from '@spinajs/authz-ir';
import type { PolicyIR } from '@spinajs/authz-ir';
import { DbDecisionLog } from '@spinajs/authz-orm/audit';
import { recordPolicyVersion } from '@spinajs/authz-orm/changelog';
import { DbScopeAttributeStore, scopeAttributeId } from '@spinajs/authz-orm/scope-attributes';

import { PAUSE_MS, ROOT, pause, worldOf } from './stack.js';
import type { Grant, TrailStack } from './stack.js';

/** A scope attribute leaf a case wrote: the two stacks key its reads differently, the dual run names them by it. */
export interface Leaf {
  readonly scope: ResourceRef;
  readonly path: string;
}

export interface CaseRun {
  readonly id: string;
  readonly leaves?: readonly Leaf[];
  /** A write the replay makes between its scan and its first head read. */
  readonly race?: () => Promise<void>;
}

export interface SwitchCase {
  readonly name: string;
  run(stack: TrailStack): Promise<CaseRun>;
  /** The trail's answer; the dual run asserts besides that lane L's report is the same. */
  check(report: ReplayReport): void;
}

const DAY_MS = 24 * 60 * 60 * 1000;
// t0 and t2 under p0, t1 and t3 under p1.
const PARENTS = ['p0', 'p1', 'p0', 'p1'];
const T0: ResourceRef = { type: 'task', id: 't0' };
const D1: ResourceRef = { type: 'doc', id: 'd1' };
const ORG: ResourceRef = { type: 'org', id: 'o1' };
const VIEWER_P0: Grant = { user: 'u0', role: 'viewer', scope: { type: 'project', id: 'p0' } };
const U0: Principal = { type: 'user', id: 'u0', authenticated: true, source: 'test', attributes: {} };
const attributes = new DbScopeAttributeStore();

const readsOf = (r: ReplayReport, kind: string) => r.reads.filter((x) => x.kind === kind);

function faithfulAllow(r: ReplayReport, evidence: 'outcome' | 'inputs-hash'): void {
  expect(r).to.deep.include({ replay: 'faithful', evidence, divergence: [] });
  expect(r.outcome).to.deep.equal({ recorded: 'allow', replayed: 'allow' });
}

/** Unreplayable, with a missing input or a gap read whose reason matches. */
function unreplayableFor(r: ReplayReport, reason: RegExp): void {
  expect(r.replay).to.equal('unreplayable');
  const reasons = [...r.missing.map((m) => m.reason), ...r.reads.flatMap((x) => (x.origin === 'gap' && x.reason !== undefined ? [x.reason] : []))];
  expect(reasons.some((t) => reason.test(t)), JSON.stringify({ missing: r.missing, reads: r.reads })).to.equal(true);
}

/** `doc:read` for everyone whose decision saw `scope.<type>.<path>` equal `value` (R-03c2's policy). */
function scopedIr(scope: ResourceRef, path: string, value: unknown): PolicyIR {
  return {
    version: 1,
    types: { user: { relations: {}, permissions: {} }, doc: { relations: {}, permissions: { view: { caveat: 'scoped', of: { intersection: [] } } } } },
    permissions: { 'doc:read': { type: 'doc', relation: 'view', list: false, source: { origin: 'test' } } },
    caveats: { scoped: { params: {}, expr: { attr: `scope.${scope.type}.${path}`, eq: value } } },
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

/** u0's allowed decision on doc:d1, logged with its captured inputs over the node `scope` as the store holds it now. */
async function tapped(ir: PolicyIR, scope: ResourceRef): Promise<string> {
  await pause(PAUSE_MS);
  const node = await attributes.get(scope);
  const records: DecisionRecord[] = [];
  const errors: unknown[] = [];
  const sink = new DbDecisionLog({ error: (e: unknown) => void errors.push(e) });
  const policy: PolicyHashSource = { policyHash: () => policyHash(ir) };
  const tap = new DecisionLogTap({ domain: 'root', sink: { write: (r) => (records.push(...r), sink.write(r)) }, mode: 'all', allowSampleRate: 1, captureInputs: true, batch: { size: 1, flushMs: 1000 }, policy, log: { error: () => undefined } });
  const decision = { allowed: true, permission: 'doc:read', resource: D1, principal: { type: 'user', id: 'u0' }, residual: TRUE, fields: { read: [], write: [] }, roles: {}, domain: 'root' };
  tap.onDecision({ principal: U0, permission: 'doc:read', resource: D1, env: {} }, decision, { env: {}, attributes: [{ ref: scope, path: '', value: node }], relations: [], modelVersions: {} }, { cached: false, durationMs: 3 });
  await tap.flush();
  if (errors.length > 0) throw new Error(`the decision log failed: ${String(errors[0])}`);
  await pause(PAUSE_MS);
  const record = records.at(0);
  if (record === undefined) throw new Error('the tap logged no decision');
  return record.id;
}

/** u0 views project p0 and reads task t0 under it: an assignment and a relation column at the decision. */
async function viewerDecision(stack: TrailStack, abac: boolean): Promise<{ id: string; grant: string }> {
  const session = await stack.session(worldOf(PARENTS, abac));
  const { id: grant } = await stack.assign(VIEWER_P0);
  const record = await stack.decided(session, 'u0', 'task:read', T0);
  await pause(PAUSE_MS);
  return { id: record.id, grant };
}

export const SWITCH_CASES: readonly SwitchCase[] = [
  {
    name: 'a stored rule written after the decision is absent at its instant',
    async run(stack) {
      const { id } = await viewerDecision(stack, false);
      await stack.inTx((tx) => stack.rules.put({ id: 'restrict-t0', kind: 'restrict', scope: T0, allow: [] }, ROOT, tx));
      return { id };
    },
    check(r) {
      faithfulAllow(r, 'outcome');
      expect(readsOf(r, 'rule').some((x) => x.origin === 'history'), JSON.stringify(r.reads)).to.equal(true);
    },
  },
  {
    name: 'a stored policy written after the decision is absent at its instant',
    async run(stack) {
      const { id } = await viewerDecision(stack, true);
      await stack.inTx((tx) => stack.policies.put({ id: 'deny-t0-read', effect: 'deny', permissions: ['task:read'], resourceTypes: ['task'] }, ROOT, tx));
      return { id };
    },
    check(r) {
      faithfulAllow(r, 'outcome');
      expect(readsOf(r, 'policy').some((x) => x.origin === 'history'), JSON.stringify(r.reads)).to.equal(true);
    },
  },
  {
    name: 'a captured scope attribute changed after the decision replays from its row history',
    async run(stack) {
      await (await stack.session(worldOf(PARENTS, false))).dispose();
      const ir = scopedIr(ORG, 'level', 2);
      await recordPolicyVersion(policyHash(ir), canonicalize(ir));
      await stack.inTx((tx) => attributes.write(ORG, { set: { level: 2 }, remove: [] }, ROOT, tx));
      const id = await tapped(ir, ORG);
      await stack.inTx((tx) => attributes.write(ORG, { set: { level: 1 }, remove: [] }, ROOT, tx));
      return { id, leaves: [{ scope: ORG, path: 'level' }] };
    },
    check(r) {
      faithfulAllow(r, 'inputs-hash');
      expect(readsOf(r, 'attribute').map((x) => [x.key, x.origin])).to.deep.equal([[scopeAttributeId('org', 'o1', 'level'), 'history']]);
    },
  },
  {
    name: 'a lost marker after the decision restarts the coverage of the resource table',
    async run(stack) {
      const { id } = await viewerDecision(stack, false);
      await stack.insertUnreported('Task', [
        { id: 't8', project_id: 'p0' },
        { id: 't9', project_id: 'p1' },
      ]);
      return { id };
    },
    check: (r) => unreplayableFor(r, /column history starts at/),
  },
  {
    name: 'a retention prune between the decision and the replay',
    async run(stack) {
      const { id, grant } = await viewerDecision(stack, false);
      await stack.inTx((tx) => stack.assignments.revoke(grant, ROOT, tx));
      // 401 days on, the 400 days of retention cut every event after the decision.
      await stack.prune(new Date(Date.now() + 401 * DAY_MS));
      return { id };
    },
    check: (r) => unreplayableFor(r, /assignment history starts at/),
  },
  {
    name: 'writes inside the ambiguity window of the decision',
    async run(stack) {
      const session = await stack.session(worldOf(PARENTS, false));
      // The window reaches 2 s back and holds the grant made 150 ms before the decision. Every coverage must be older
      // than the window, or both stacks answer "the history starts at" before they look at the change.
      stack.window({ clockSkewMs: 2_000, commitLagMs: 40 });
      await pause(3_000);
      const { id: grant } = await stack.assign(VIEWER_P0);
      const record = await stack.decided(session, 'u0', 'task:read', T0);
      await stack.inTx((tx) => stack.assignments.revoke(grant, ROOT, tx));
      return { id: record.id };
    },
    check: (r) => unreplayableFor(r, /within the ambiguity window/),
  },
  {
    name: 'a write between the scan and the head reads of the replay',
    async run(stack) {
      const { id, grant } = await viewerDecision(stack, false);
      let n = 0;
      return { id, race: () => stack.inTx(async (tx) => void (await stack.assignments.update(grant, { tags: [`race-${++n}`] }, ROOT, tx))) };
    },
    check(r) {
      expect(r.replay).to.not.equal('divergent');
      const read = readsOf(r, 'assignment').at(0);
      expect(read, JSON.stringify(r.reads)).to.not.equal(undefined);
      // The key changed after the decision: its current row is never its state at the decision.
      expect(read?.origin).to.be.oneOf(['history', 'gap']);
    },
  },
  {
    name: 'a tuple, an assignment and a relation column changed after the decision',
    async run(stack) {
      const session = await stack.session(worldOf(PARENTS, false));
      const orm = session.lane?.orm;
      if (orm === undefined) throw new Error('the e2e session has no orm lane');
      const { id: grant } = await stack.assign(VIEWER_P0);
      await stack.tuples.write([{ object: D1, relation: 'viewer', subject: { type: 'user', id: 'u0' } }], [], ROOT);
      const record = await stack.decided(session, 'u0', 'task:read', T0);
      await pause(PAUSE_MS);
      await stack.inTx((tx) => stack.assignments.revoke(grant, ROOT, tx));
      await stack.tuples.write([], [{ object: D1, relation: 'viewer', subject: { type: 'user', id: 'u0' } }], ROOT);
      await runWithPrincipal(SYSTEM, () => orm.run({ op: 'update', model: 'Task', values: { project_id: 'p1' }, where: { id: 't0' } }));
      return { id: record.id };
    },
    check(r) {
      faithfulAllow(r, 'outcome');
      expect(readsOf(r, 'assignment').some((x) => x.origin === 'history'), JSON.stringify(r.reads)).to.equal(true);
      expect(readsOf(r, 'column').some((x) => x.origin === 'history'), JSON.stringify(r.reads)).to.equal(true);
    },
  },
  {
    name: 'a recorded allow that the policy denies at its instant is divergent',
    async run(stack) {
      await (await stack.session(worldOf(PARENTS, false))).dispose();
      // The policy asks for level 2; the store, and so the captured inputs, hold 1: the logged allow is wrong.
      const ir = scopedIr(ORG, 'level', 2);
      await recordPolicyVersion(policyHash(ir), canonicalize(ir));
      await stack.inTx((tx) => attributes.write(ORG, { set: { level: 1 }, remove: [] }, ROOT, tx));
      return { id: await tapped(ir, ORG), leaves: [{ scope: ORG, path: 'level' }] };
    },
    check(r) {
      expect(r.replay).to.equal('divergent');
      expect(r.outcome).to.deep.equal({ recorded: 'allow', replayed: 'deny' });
      expect(r.divergence.map((d) => d.part)).to.deep.equal(['outcome']);
    },
  },
  {
    name: 'a stored rule of another resource type, removed after the decision, is read from its image',
    async run(stack) {
      const session = await stack.session(worldOf(PARENTS, false));
      await stack.assign(VIEWER_P0);
      await stack.inTx((tx) => stack.rules.put({ id: 'restrict-docs', kind: 'restrict', scope: VIEWER_P0.scope, resourceTypes: ['doc'], allow: [] }, ROOT, tx));
      const record = await stack.decided(session, 'u0', 'task:read', T0);
      await pause(PAUSE_MS);
      await stack.inTx((tx) => stack.rules.delete('restrict-docs', tx));
      return { id: record.id };
    },
    check(r) {
      // Read without its resource types the rule would apply to tasks, be opaque, and leave the replay undecided.
      faithfulAllow(r, 'outcome');
      expect(readsOf(r, 'rule').some((x) => x.origin === 'history'), JSON.stringify(r.reads)).to.equal(true);
    },
  },
  {
    name: 'a stored policy that alone allowed the decision, removed after it, is read from its image',
    async run(stack) {
      const session = await stack.session(worldOf(PARENTS, true));
      const { tags } = await stack.inTx((tx) => stack.policies.put({ id: 'permit-task-read', effect: 'permit', permissions: ['task:read'], resourceTypes: ['task'] }, ROOT, tx));
      // What AuthzAdmin does after its commit: the ABAC model reloads its stores on these tags.
      const { authz } = session;
      if (authz?.invalidate === undefined) throw new Error('the e2e session cannot invalidate');
      authz.invalidate(tags);
      const record = await stack.decided(session, 'u0', 'task:read', T0);
      await pause(PAUSE_MS);
      await stack.inTx((tx) => stack.policies.delete('permit-task-read', tx));
      return { id: record.id };
    },
    check(r) {
      // u0 holds no role: an image that does not load, or today's empty store, replays a deny.
      faithfulAllow(r, 'outcome');
      expect(readsOf(r, 'policy').some((x) => x.origin === 'history'), JSON.stringify(r.reads)).to.equal(true);
    },
  },
];
