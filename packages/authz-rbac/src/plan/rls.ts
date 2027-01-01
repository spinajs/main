import { RlsPlanSource, RlsSubjectKeys } from '@spinajs/authz-orm/plan';
import type { AuthorizationModel, ModelListPlan, PermissionDef, PlanTerm, Principal, ResourceType } from '@spinajs/authz';
import { Injectable, Singleton } from '@spinajs/di';

import { RbacModel } from '../model/model.js';
import { RbacService, modelTables } from '../model/service.js';
import type { CompiledGrant } from '../model/grants.js';
import { RBAC_ASSIGNMENT_PLAN_OP, rbacPlanArgs } from './args.js';
import { intersectScopeTypes } from './scope-types.js';
import type { RbacPlanRole, RbacTagHolders } from './args.js';

const term = (roles: readonly RbacPlanRole[], deny = false, tagHolders?: readonly RbacTagHolders[]): PlanTerm =>
  Object.freeze({ op: RBAC_ASSIGNMENT_PLAN_OP, args: rbacPlanArgs({ subjects: [], roles, global: true, ...(deny ? { deny: true as const } : {}), ...(tagHolders ? { tagHolders } : {}) }) });

/** The permit roles a stored assignment may name, grouped by the scope types each may be held at: the assignments whose tags a check counts. */
function tagHolders(model: RbacModel): RbacTagHolders[] {
  const graph = model.roleGraph();
  const groups = new Map<string, { roles: string[]; scopeTypes?: readonly string[] }>();
  for (const name of graph.names) {
    const r = graph.get(name);
    if (!r || !r.assignable || r.def.deny === true) continue;
    const key = JSON.stringify(r.scopeTypes ?? null);
    const group = groups.get(key) ?? { roles: [], ...(r.scopeTypes ? { scopeTypes: r.scopeTypes } : {}) };
    group.roles.push(name);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The role entries one grant of `role` gives on `type`: one per relation, else one carrying its tag. */
function entriesOf(role: string, scopeTypes: readonly string[] | undefined, g: CompiledGrant): RbacPlanRole[] {
  const types = intersectScopeTypes(scopeTypes, g.grantedAt);
  if (types !== undefined && types.length === 0) return [];
  const base = { role, ...(types ? { scopeTypes: types } : {}) };
  if (g.relations) return g.relations.map((relation) => ({ ...base, relation }));
  return [{ ...base, ...(g.requiresTag !== undefined ? { tag: g.requiresTag } : {}) }];
}

/** The entries of `role` for `permission` on `type`; @throws Error for what no assignment row shows */
function roleEntries(model: RbacModel, role: string, permission: PermissionDef, type: ResourceType): RbacPlanRole[] {
  const grants = model.grantIndex();
  const { ladders, implies } = modelTables(model);
  if (implies?.of(role).some((i) => grants.grants(i.role, permission.name).length > 0)) throw new Error(`rbac: role '${role}' implies a role that grants ${permission.name}; implied roles are not in row level security`);
  const out: RbacPlanRole[] = [];
  for (const g of grants.grants(role, permission.name)) {
    if ((ladders && !ladders.appliesAt(g, type)) || (g.patterns && !g.patterns.some((p) => p.type === type))) continue;
    if (model.configRoles().has(role)) throw new Error(`rbac: role '${role}' comes from authz.rbac.anonymousRoles or serviceRoles, which no assignment row holds`);
    out.push(...entriesOf(role, model.roleGraph().get(role)!.scopeTypes, g));
  }
  return out;
}

/**
 * The RBAC list plan for any principal (`authz:rls`): every role whose grants give `permission` on `type`
 * (its `extends` closure and ladder included), each with the scope types, tag and relation of its grant,
 * a tag read on the granting assignment or on a permit role's assignment on the row's path,
 * at the row, an ancestor, the bare type or $global; deny roles, at their scope types, as the exclusion.
 * The subjects come from the session. What the stored assignments cannot show fails as an Error the generator reports (AUTHZ020).
 */
export function rbacRlsPlan(model: RbacModel, permission: PermissionDef, type: ResourceType): ModelListPlan {
  const supported = model.listSupport(permission, type);
  if (supported !== true) throw new Error(supported.reason);
  const graph = model.roleGraph();
  const grants = model.grantIndex();
  const entries = new Map<string, RbacPlanRole>();
  // A check ignores a stored assignment its role does not admit (assignmentProblem), of a deny role too.
  const assignable = graph.names.filter((r) => graph.get(r)?.assignable);
  for (const role of assignable) for (const e of roleEntries(model, role, permission, type)) entries.set(JSON.stringify(e), e);
  const denying = assignable.filter((r) => grants.denies(r, permission.name)).map((r): RbacPlanRole => ({ role: r, scopeTypes: graph.get(r)?.scopeTypes }));
  if (entries.size === 0 && denying.length === 0) return Object.freeze({ kind: 'abstain' });
  const permit = [...entries.values()];
  const holders = permit.some((e) => e.tag !== undefined) ? tagHolders(model) : undefined;
  return Object.freeze({ kind: 'terms', permit: permit.length === 0 ? [] : [term(permit, false, holders)], deny: denying.length === 0 ? [] : [term(denying, true)] });
}

function rbacModel(model: AuthorizationModel): RbacModel {
  if (!(model instanceof RbacModel)) throw new Error(`rbac: the domain's model 'rbac' is not an RbacModel`);
  return model;
}

@Singleton()
@Injectable(RlsPlanSource)
export class RbacRlsPlanSource extends RlsPlanSource {
  readonly model = 'rbac';

  plan(model: AuthorizationModel, permission: PermissionDef, type: ResourceType): ModelListPlan {
    return rbacRlsPlan(rbacModel(model), permission, type);
  }
}

/** RBAC's session keys: the principal's own, its companions', the type wildcards and the subject sets it is a member of (RbacService.subjectKeysOf). */
@Singleton()
@Injectable(RlsSubjectKeys)
export class RbacRlsSubjectKeys extends RlsSubjectKeys {
  readonly model = 'rbac';

  async keys(model: AuthorizationModel, principal: Principal, actor?: Principal): Promise<readonly string[]> {
    return this.under(model, principal, await this.roles(model, principal, actor));
  }

  /** A role ceiling narrows permits only: a deny reads the keys without it. */
  override async denyKeys(model: AuthorizationModel, principal: Principal, actor?: Principal): Promise<readonly string[] | undefined> {
    return (await this.roles(model, principal, actor)) === undefined ? undefined : this.under(model, principal, undefined);
  }

  override async roles(model: AuthorizationModel, principal: Principal, actor?: Principal): Promise<readonly string[] | undefined> {
    return rbacModel(model).permitRoles(principal, actor);
  }

  private under(model: AuthorizationModel, principal: Principal, roles: readonly string[] | undefined): Promise<readonly string[]> {
    return new RbacService(rbacModel(model)).subjectKeysOf({ ...principal, ceiling: { ...principal.ceiling, roles } });
  }
}
