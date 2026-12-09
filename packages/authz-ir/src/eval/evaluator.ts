import { compilePermissionGlob, isPermissionGlob } from '@spinajs/authz';
import type { ConditionFunction, Permission } from '@spinajs/authz';

import { GLOBAL_OBJECT, GLOBAL_TYPE, boundTypes, relationOn } from '../ir.js';
import type { ObjectRef, PermissionBinding, PolicyIR, PrincipalFacts, RelationName, TupleSubjectRef, TypeName } from '../ir.js';
import { CaveatEvaluator } from './caveats.js';
import type { CaveatContext } from './caveats.js';
import { IRLimitExceeded, Walker, objectLabel, readSubjects } from './check.js';
import { expandUserset } from './expand.js';
import type { UsersetTree } from './expand.js';
import { objectCandidates, subjectCandidates } from './list.js';
import { and3, explainNode } from './explain.js';
import type { ExplainNode, Truth } from './explain.js';

/**
 * Where the evaluator reads relationships. `read` serves `tuples`, `ancestor` and `resolver` relations, `column` serves
 * column-derived ones (G3); `reverse` serves them all for list queries. A source that cannot read a `resolver` relation
 * throws `TupleSourceGap`, so the walk answers `unknown` there.
 */
export interface TupleSource {
  read(object: ObjectRef, relation: RelationName): AsyncIterable<TupleSubjectRef>;
  reverse(subject: TupleSubjectRef, relation: RelationName, objectType: TypeName): AsyncIterable<ObjectRef>;
  column(model: string, column: string, object: ObjectRef): Promise<ObjectRef | undefined>;
}

export interface EvalInput {
  principal: PrincipalFacts;
  /** Who made the request when it is not the principal (`CheckInput.actor`); under `inherit` delegation the agent acts, as in the engine. */
  actor?: PrincipalFacts;
  permission: Permission;
  /** The id is required except on `$global`, whose one object it names by default. */
  resource: { readonly type: TypeName; readonly id?: string };
  context?: CaveatContext;
  /** The instant caveats and ceilings see; default now. */
  at?: Date;
}

export interface IREvaluatorOptions {
  /** Tuple hops from the requested object (default 8, as ReBAC). */
  maxDepth?: number;
  /** Node evaluations per check (default 10000, as ReBAC); past it the answer is `unknown`. */
  maxCalls?: number;
  /** Condition functions caveats may call; default the core built-ins. */
  functions?: readonly ConditionFunction[];
}

export interface CheckResult {
  truth: Truth;
  tree: ExplainNode;
}

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const FORBIDDEN_DELEGATES: ReadonlySet<string> = new Set(['system', 'unattended']);

/**
 * The reference evaluator of a `PolicyIR`: the oracle the engine is fuzzed against (Z6), the replay evaluator
 * (L3) and the verifier's semantics (G20). Answers are three-valued and come with an explain tree.
 */
export class IREvaluator {
  protected readonly maxDepth: number;
  protected readonly maxCalls: number;
  protected readonly caveats: CaveatEvaluator;

  constructor(
    protected readonly ir: PolicyIR,
    protected readonly tuples: TupleSource,
    options: IREvaluatorOptions = {},
  ) {
    this.maxDepth = options.maxDepth ?? 8;
    this.maxCalls = options.maxCalls ?? 10_000;
    this.caveats = new CaveatEvaluator(ir, options.functions);
  }

  /** `allowed(p, perm, r) = perm(p, r) ∧ ceiling(p, perm, r) ∧ delegation(p, perm, r)` (G6). */
  async check(input: EvalInput): Promise<CheckResult> {
    if (this.ir.principal.companions === 'refuse' && carriesCompanions(input.principal)) return { truth: 'deny', tree: explainNode(`${input.principal.type}:${input.principal.id} carries companions`, 'deny', 'principal.companions') };
    const binding = own(this.ir.permissions, input.permission) ? this.ir.permissions[input.permission] : undefined;
    const resource = rootRef(input.resource);
    if (binding === undefined) return { truth: 'deny', tree: explainNode(`${input.permission} is bound to no relation`, 'deny', 'permissions') };
    const relation = relationOn(binding, resource.type);
    if (relation === undefined) return { truth: 'deny', tree: explainNode(`${input.permission} applies to ${boundTypes(binding).join(', ')}, not ${resource.type}`, 'deny', `permissions.${input.permission}`) };
    return this.asPrincipal(input.principal, [], 0, { ...input, resource }, { ...binding, type: resource.type, relation });
  }

  /** One level of the userset rewrite of `object#relation` (Zanzibar Expand). @throws TypeError for an unknown relation */
  expand(object: EvalInput['resource'], relation: RelationName): Promise<UsersetTree> {
    return expandUserset(this.ir, this.tuples, rootRef(object), relation);
  }

  /** Objects of `type` the check allows, sorted; see `objectCandidates` for what is enumerable. @throws IRLimitExceeded */
  async *listObjects(input: Omit<EvalInput, 'resource'> & { type: TypeName }): AsyncIterable<ObjectRef> {
    const binding = own(this.ir.permissions, input.permission) ? this.ir.permissions[input.permission] : undefined;
    if (binding === undefined || relationOn(binding, input.type) === undefined) return;
    for (const resource of await objectCandidates(this.ir, this.tuples, input.principal, input.type, this.maxCalls)) {
      if ((await this.check({ ...input, resource })).truth === 'allow') yield resource;
    }
  }

  /** Subjects of `subjectType` (the wildcard included) the check allows on `object`, sorted. @throws IRLimitExceeded */
  async *listSubjects(object: EvalInput['resource'], permission: Permission, subjectType: TypeName): AsyncIterable<TupleSubjectRef> {
    const resource = rootRef(object);
    for (const s of await subjectCandidates(this.ir, this.tuples, resource, subjectType, this.maxCalls)) {
      if ((await this.check({ principal: { type: s.type, id: s.id }, permission, resource })).truth === 'allow') yield s;
    }
  }

  private async asPrincipal(p: PrincipalFacts, ceilings: ReadonlyArray<PrincipalFacts['ceiling']>, hops: number, input: EvalInput & { resource: ObjectRef }, binding: PermissionBinding): Promise<CheckResult> {
    const applied = [...ceilings, p.ceiling];
    const delegate = this.ir.principal.delegation ? p.onBehalfOf : undefined;
    if (delegate === undefined) return this.core(p, applied, input, binding);
    const label = `${p.type}:${p.id} on behalf of ${delegate.type}:${delegate.id}`;
    if (FORBIDDEN_DELEGATES.has(delegate.type)) return { truth: 'deny', tree: explainNode(label, 'deny', 'principal.delegation') };
    if (hops >= this.maxDepth) return { truth: 'unknown', tree: explainNode(`${label}: delegation deeper than ${this.maxDepth}`, 'unknown', 'limit') };
    if (p.delegation === 'inherit') {
      // The engine's runActor: the request's actor, else the request principal, however long the inherit chain.
      const r = await this.asPrincipal(delegate, applied, hops + 1, { ...input, actor: input.actor ?? p }, binding);
      return { truth: r.truth, tree: explainNode(`${label} (inherit)`, r.truth, 'principal.delegation', [r.tree]) };
    }
    const agent = await this.core(p, applied, input, binding);
    // The engine checks an intersect delegate as a request of its own, which names no actor.
    const on = await this.asPrincipal(delegate, [], hops + 1, { ...input, actor: undefined }, binding);
    const truth = and3(agent.truth, on.truth);
    return { truth, tree: explainNode(`${label} (intersect)`, truth, 'principal.delegation', [agent.tree, on.tree]) };
  }

  private async core(p: PrincipalFacts, ceilings: ReadonlyArray<PrincipalFacts['ceiling']>, input: EvalInput & { resource: ObjectRef }, binding: PermissionBinding): Promise<CheckResult> {
    const label = `${p.type}:${p.id} ${input.permission} ${objectLabel(input.resource)}`;
    const at = input.at ?? new Date();
    const children: ExplainNode[] = [];
    let bound: Truth = 'allow';
    if (this.ir.principal.ceiling && ceilings.some((c) => c !== undefined)) {
      const ceiling = await this.ceiling(ceilings, input.permission, input.resource, at);
      children.push(ceiling);
      if (ceiling.truth === 'deny') return { truth: 'deny', tree: explainNode(label, 'deny', `permissions.${input.permission}`, children) };
      bound = ceiling.truth;
    }
    const walker = new Walker({ ir: this.ir, tuples: this.tuples, caveats: this.caveats, input: { principal: p, actor: input.actor, permission: input.permission, resource: input.resource, context: input.context, at }, maxDepth: this.maxDepth, maxCalls: this.maxCalls, blocked: this.blockedRoles(ceilings) });
    try {
      const step = await walker.node(input.resource, binding.relation, 0);
      children.push(step.node);
      const truth = and3(bound, step.truth);
      return { truth, tree: explainNode(label, truth, `permissions.${input.permission}`, children) };
    } catch (e) {
      if (!(e instanceof IRLimitExceeded)) throw e;
      children.push(explainNode(e.message, 'unknown', 'limit'));
      return { truth: 'unknown', tree: explainNode(label, 'unknown', `permissions.${input.permission}`, children) };
    }
  }

  /** The engine's ceiling rules (`authz/src/engine/ceiling.ts`): permission globs, expiry, and resources covering the object or an ancestor. */
  private async ceiling(ceilings: ReadonlyArray<PrincipalFacts['ceiling']>, permission: Permission, resource: ObjectRef, at: Date): Promise<ExplainNode> {
    let walk: { nodes: ObjectRef[]; gaps: ExplainNode[] } | undefined;
    let unknown: ExplainNode | undefined;
    for (const c of ceilings) {
      if (c === undefined) continue;
      if (c.permissions !== undefined && !c.permissions.some((g) => isPermissionGlob(g) && compilePermissionGlob(g)(permission))) return explainNode(`${permission} is outside the ceiling`, 'deny', 'principal.ceiling');
      if (c.expiresAt !== undefined && !(at.getTime() < Date.parse(c.expiresAt))) return explainNode(`the ceiling expired at ${c.expiresAt}`, 'deny', 'principal.ceiling');
      if (c.resources === undefined) continue;
      const w = (walk ??= await this.ancestors(resource));
      if (c.resources.some((e) => [resource, ...w.nodes].some((n) => e.type === n.type && (e.id === undefined || e.id === n.id)))) continue;
      if (w.gaps.length === 0) return explainNode(`${objectLabel(resource)} is outside the ceiling resources`, 'deny', 'principal.ceiling');
      unknown ??= explainNode(`${objectLabel(resource)} is outside the ceiling resources as far as the ancestors are known`, 'unknown', 'principal.ceiling', w.gaps);
    }
    return unknown ?? explainNode('within the ceiling', 'allow', 'principal.ceiling');
  }

  /** Every object up the `ancestry` relation, nearest first, and the partial reads on the way. */
  protected async ancestors(object: ObjectRef): Promise<{ nodes: ObjectRef[]; gaps: ExplainNode[] }> {
    const out: ObjectRef[] = [];
    const gaps: ExplainNode[] = [];
    const seen = new Set([objectLabel(object)]);
    let frontier = [object];
    for (let depth = 0; depth < this.maxDepth && frontier.length > 0; depth++) {
      const next: ObjectRef[] = [];
      for (const o of frontier) {
        const rel = own(this.ir.types, o.type) ? this.ir.types[o.type].relations[this.ir.principal.ancestry] : undefined;
        if (rel === undefined) continue;
        const read = await readSubjects(this.tuples, o, this.ir.principal.ancestry, rel);
        if (read.gap) gaps.push(explainNode(read.gap.message, 'unknown', 'gap'));
        for (const s of read.subjects) {
          const ref = { type: s.type, id: s.id };
          if (s.relation !== undefined || seen.has(objectLabel(ref))) continue;
          seen.add(objectLabel(ref));
          out.push(ref);
          next.push(ref);
        }
      }
      frontier = next;
    }
    return { nodes: out, gaps };
  }

  private blockedRoles(ceilings: ReadonlyArray<PrincipalFacts['ceiling']>): Set<string> {
    const blocked = new Set<string>();
    if (!this.ir.principal.ceiling) return blocked;
    for (const c of ceilings) {
      if (c?.roles === undefined) continue;
      for (const [role, relations] of Object.entries(this.ir.principal.roles)) if (!c.roles.includes(role)) for (const r of relations) blocked.add(`${r.type}#${r.relation}`);
    }
    return blocked;
  }
}

function rootRef(r: EvalInput['resource']): ObjectRef {
  if (r.type === GLOBAL_TYPE && (r.id === undefined || r.id === GLOBAL_OBJECT.id)) return GLOBAL_OBJECT;
  if (typeof r.id !== 'string' || r.id === '') throw new TypeError(`IREvaluator checks one object; ${r.type} has no id`);
  return { type: r.type, id: r.id };
}

// The engine's gate stops at the same depth (principal-gate.ts).
const MAX_CHAIN = 64;

/** The engine's `authz.principals.companions: 'refuse'` gate: the principal or one of its onBehalfOf chain carries companions. */
function carriesCompanions(p: PrincipalFacts): boolean {
  let hops = 0;
  for (let f: PrincipalFacts | undefined = p; f !== undefined; f = f.onBehalfOf) {
    if (hops++ > MAX_CHAIN || (f.companions?.length ?? 0) > 0) return true;
  }
  return false;
}
