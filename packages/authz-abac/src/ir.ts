import { GLOBAL } from '@spinajs/authz';
import type { Condition, ConditionOp, ConditionOperand, ParsedCondition, Permission, PermissionRegistry, ResourceType } from '@spinajs/authz';
import { stableStringify, storedPolicyName } from '@spinajs/authz-ir';
import type { CaveatDef, CaveatParamType, FragmentBinding, IRFragment, OpaqueRef, Rewrite, TypeDef } from '@spinajs/authz-ir';
import { sha256 } from '@spinajs/util/crypto';

import { PolicyIndex } from './model/policies.js';
import type { LoadedPolicy } from './model/policies.js';

export interface AbacIROptions {
  /** Default 'abac'. */
  readonly model?: string;
  /** Stores whose policies are not compiled (IRCompileContext.stored 'opaque'): each adds a stored placeholder to every permission. */
  readonly storedStores?: readonly string[];
}

export interface AbacPolicyTerms {
  readonly permit: Map<Permission, Rewrite[]>;
  readonly deny: Map<Permission, Rewrite[]>;
  /** Per permission and resource type of its definition, the permit terms there; `permit` holds those of the first type of the registry passed in. */
  readonly permitAt: Map<Permission, Map<ResourceType, Rewrite[]>>;
  readonly denyAt: Map<Permission, Map<ResourceType, Rewrite[]>>;
  readonly caveats: Record<string, CaveatDef>;
  readonly opaque: OpaqueRef[];
}

/** Every principal: an intersection of nothing holds. */
const EVERYONE: Rewrite = { intersection: [] };

const union = (items: Rewrite[]): Rewrite => (items.length === 1 ? items[0] : { union: items });
const NEVER: Rewrite = { priority: [] };
const anyOf = (items: Rewrite[]): Rewrite => (items.length === 0 ? NEVER : union(items));
const safe = (s: string): string => s.replace(/[^A-Za-z0-9_]/g, '_');

/** The relation that holds a permission's permit or deny policies on its resource type (`abac_permit_<P>`). */
export const abacRelation = (side: 'permit' | 'deny', permission: Permission): string => `abac_${side}_${safe(permission)}`;

/**
 * The caveat a policy with targets or a `when` compiles to. Ids that differ only in characters `safe` replaces share
 * the name: the first policy holds it, one with another condition gets `abacid_<sha256 of its id>`.
 */
export const abacCaveatName = (policyId: string): string => `abac_${safe(policyId)}`;

/**
 * Policies become caveated union members of `abac_permit_<P>` (permit) or `abac_deny_<P>` (deny) on each resource
 * type of the permission a policy applies to (G4). Principal and actor types join the policy's `when` in its caveat.
 * A non-global `scope` and an `expiresAt` cannot be read from the IR's data and are `opaque` terms, as are the
 * condition functions a `when` calls.
 */
export function abacToIR(policies: readonly LoadedPolicy[], registry: PermissionRegistry, options: AbacIROptions = {}): IRFragment {
  const model = options.model ?? 'abac';
  const terms = abacPolicyTerms(policies, registry);
  const { caveats, opaque } = terms;
  const placeholders = (options.storedStores ?? []).map((store) => opaqueTerm(storedPolicyName(model, store), opaque));
  const names = placeholders.length > 0 ? registry.all().map((d) => d.name).sort() : [...terms.permitAt.keys()];
  const types: Record<string, TypeDef> = {};
  const permissions: Record<Permission, FragmentBinding> = {};
  for (const permission of names) {
    const sides = sidesOf(permission, registry, terms, placeholders);
    if (sides.length === 0) continue;
    const permit = sides.some((s) => s.permits.length > 0) ? abacRelation('permit', permission) : undefined;
    const deny = sides.some((s) => s.denies.length > 0) ? abacRelation('deny', permission) : undefined;
    for (const s of sides) {
      const def = (types[s.type] ??= { relations: {}, permissions: {} });
      if (permit !== undefined) def.permissions[permit] = anyOf(s.permits);
      if (deny !== undefined) def.permissions[deny] = anyOf(s.denies);
    }
    permissions[permission] = bindingOf(sides, permit, deny, { list: registry.get(permission)?.list === true, source: { origin: `config:authz.${model}.policies` } });
  }
  return { model, types, permissions, caveats, opaque };
}

interface Side {
  readonly type: ResourceType;
  readonly permits: Rewrite[];
  readonly denies: Rewrite[];
}

/** The types of `permission` with a term on either side, in the order of its definition. */
function sidesOf(permission: Permission, registry: PermissionRegistry, terms: AbacPolicyTerms, placeholders: readonly Rewrite[]): Side[] {
  const at = (side: Map<Permission, Map<ResourceType, Rewrite[]>>, type: ResourceType): Rewrite[] => [...(side.get(permission)?.get(type) ?? []), ...placeholders];
  return (registry.get(permission)?.types ?? []).map((type) => ({ type, permits: at(terms.permitAt, type), denies: at(terms.denyAt, type) })).filter((s) => s.permits.length + s.denies.length > 0);
}

function bindingOf(sides: readonly Side[], permit: string | undefined, deny: string | undefined, rest: Pick<FragmentBinding, 'list' | 'source'>): FragmentBinding {
  return { type: sides[0].type, ...(sides.length > 1 ? { also: sides.slice(1).map((s) => s.type) } : {}), ...(permit === undefined ? {} : { permit }), ...(deny === undefined ? {} : { deny }), ...rest };
}

/** The permit and deny terms of each permission the policies apply to, on each of its types; `abacToIR` unions them, decision replay splices them into a stored placeholder. */
export function abacPolicyTerms(policies: readonly LoadedPolicy[], registry: PermissionRegistry): AbacPolicyTerms {
  const index = new PolicyIndex(policies, registry);
  const caveats: Record<string, CaveatDef> = {};
  const opaque: OpaqueRef[] = [];
  const out: AbacPolicyTerms = { permit: new Map(), deny: new Map(), permitAt: new Map(), denyAt: new Map(), caveats, opaque };
  const term = (p: LoadedPolicy): Rewrite => policyTerm(p, caveats, opaque);
  for (const permission of [...index.permissions()].sort()) {
    const types = registry.get(permission)?.types ?? [];
    if (types.length === 0) continue;
    const permits = new Map<ResourceType, Rewrite[]>();
    const denies = new Map<ResourceType, Rewrite[]>();
    // The first type first: its terms create the opaque refs and caveats in the order the single-type IR had.
    for (const type of types) {
      const candidates = index.candidates(permission, type);
      permits.set(type, candidates.filter((p) => p.policy.effect === 'permit').map(term));
      denies.set(type, candidates.filter((p) => p.policy.effect === 'deny').map(term));
    }
    out.permit.set(permission, permits.get(types[0]) ?? []);
    out.deny.set(permission, denies.get(types[0]) ?? []);
    out.permitAt.set(permission, permits);
    out.denyAt.set(permission, denies);
  }
  return out;
}

function policyTerm(p: LoadedPolicy, caveats: Record<string, CaveatDef>, opaque: OpaqueRef[]): Rewrite {
  const term = policyCaveat(p, caveats, opaque);
  const restrictions: Rewrite[] = [];
  const scope = p.policy.scope;
  if (scope !== undefined && !(scope.type === GLOBAL.type && scope.id === undefined)) restrictions.push(opaqueTerm(`abac scope of policy ${p.policy.id}`, opaque));
  if (p.expiresAt !== undefined) restrictions.push(opaqueTerm(`abac expiry of policy ${p.policy.id}`, opaque));
  return restrictions.length === 0 ? term : { intersection: [term, ...restrictions] };
}

/** Every principal, under the policy's caveat when it has targets or a `when`. */
function policyCaveat(p: LoadedPolicy, caveats: Record<string, CaveatDef>, opaque: OpaqueRef[]): Rewrite {
  const conditions: Condition[] = [];
  const params: Record<string, CaveatParamType> = {};
  if (p.policy.actorTypes) {
    conditions.push({ attr: 'actor.type', in: [...p.policy.actorTypes] });
    params['actor.type'] = 'string';
  }
  if (p.policy.when !== undefined && p.when !== undefined) {
    conditions.push(p.policy.when);
    inferParams(p.when, params);
    for (const fn of p.when.facts.functions) if (!opaque.some((o) => o.name === fn)) opaque.push({ kind: 'condition-function', name: fn });
  }
  const principalTypes = p.policy.principalTypes === undefined ? undefined : [...p.policy.principalTypes].sort();
  if (conditions.length === 0 && principalTypes === undefined) return EVERYONE;
  let name = abacCaveatName(p.policy.id);
  const expr: Condition = conditions.length === 0 ? { all: [] } : conditions.length === 1 ? conditions[0] : { all: conditions };
  const def: CaveatDef = { params, expr, ...(principalTypes === undefined ? {} : { principalTypes }) };
  // A policy compiles once per permission and type, so an equal definition under the name is the usual case.
  if (Object.hasOwn(caveats, name) && stableStringify(caveats[name]) !== stableStringify(def)) name = `abacid_${sha256(p.policy.id)}`;
  caveats[name] = def;
  return { caveat: name, of: EVERYONE };
}

function opaqueTerm(name: string, opaque: OpaqueRef[]): Rewrite {
  if (!opaque.some((o) => o.name === name)) opaque.push({ kind: 'rewrite', name });
  return { opaque: name };
}

/** A parameter per attribute path the condition reads, typed from the operands it is compared with. */
function inferParams(c: ParsedCondition, params: Record<string, CaveatParamType>): void {
  switch (c.kind) {
    case 'all':
    case 'any':
      for (const item of c.items) inferParams(item, params);
      return;
    case 'not':
      inferParams(c.item, params);
      return;
    case 'fn':
      for (const ref of c.facts.refs) params[ref] ??= 'string';
      return;
    case 'cmp':
      params[c.attr.text] ??= literalType(c.op, c.operand);
      if (c.operand.kind === 'ref') params[c.operand.ref.text] ??= c.op === 'in' || c.op === 'nin' ? 'list<string>' : params[c.attr.text];
  }
}

function literalType(op: ConditionOp, operand: ConditionOperand): CaveatParamType {
  if (operand.kind === 'ref' || op === 'null') return 'string';
  const v = Array.isArray(operand.value) ? (operand.value as unknown[])[0] : operand.value;
  if (typeof v === 'number') return 'double';
  if (typeof v === 'boolean') return 'bool';
  return 'string';
}
