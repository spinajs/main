import { AuthzConfigError } from '@spinajs/authz';
import type { AuthorizationModel, ModelListPlan, PermissionDef, Principal, ResourceType } from '@spinajs/authz';
import { PlanTermCompiler, RlsPlanSource, RlsSubjectKeys } from '@spinajs/authz-orm/plan';
import type { RlsRow } from '@spinajs/authz-orm/plan';
import { Injectable, Singleton } from '@spinajs/di';
import { outer } from '@spinajs/orm';
import type { IWhereBuilder, OuterColumn } from '@spinajs/orm';

import { subjectKey } from '../keys.js';
import { reachFind, rebacHolders, rebacListSupport } from '../model/filter.js';
import { RebacModel } from '../model/model.js';
import type { CompiledRewrite, NamespaceSchema } from '../namespace/compile.js';
import { AUTHZ_REBAC_TUPLE_TABLE } from '../stores/db.js';

/** The list-plan term of a ReBAC permission for row level security only (`authz:rls`); `.accessible()` plans use `rebac.tuples`. */
export const REBAC_RLS_PLAN_OP = 'rebac.rls';

/**
 * A relation's rewrite unrolled for any principal: `tuples` holds when the object has a tuple of the relation
 * whose subject key is one of the session's (the principal's own and the usersets it is in), `arrow` when one
 * of the object's `tupleset` tuples names an object of `type` for which `expr` holds.
 */
export type RebacRlsExpr = { readonly tuples: string } | { readonly arrow: { readonly tupleset: string; readonly type: ResourceType; readonly expr: RebacRlsExpr } } | { readonly any: readonly RebacRlsExpr[] } | { readonly all: readonly RebacRlsExpr[] };

// A policy holds one sub-query per node; past this the rewrite is something the database should not evaluate.
const MAX_NODES = 2000;

/**
 * The rewrite of `name` on `t` with at most `budget` tuple-to-userset hops, as the list plan expands it. Subject
 * sets are not unrolled: the session's subject keys carry the usersets the principal is in.
 * @throws Error for an exclusion or a rewrite of more than MAX_NODES nodes
 */
export function rebacRlsExpr(schema: NamespaceSchema, t: ResourceType, name: string, budget: number): RebacRlsExpr {
  let nodes = 0;
  const node = <E extends RebacRlsExpr>(e: E): E => {
    if (++nodes > MAX_NODES) throw new Error(`rebac: the rewrite of ${t}#${name} unrolls to more than ${MAX_NODES} sub-queries`);
    return e;
  };
  const named = (type: ResourceType, n: string, left: number): RebacRlsExpr => (schema.relation(type, n) ? node({ tuples: n }) : rewrite(type, schema.permission(type, n)!, left));
  const rewrite = (type: ResourceType, r: CompiledRewrite, left: number): RebacRlsExpr => {
    switch (r.kind) {
      case 'computed':
        return named(type, r.name, left);
      case 'ttu': {
        const targets = left < 1 ? [] : (schema.relation(type, r.tupleset)?.direct ?? []).filter((x) => schema.namespaces.has(x));
        return node({ any: targets.map((x) => node({ arrow: { tupleset: r.tupleset, type: x, expr: named(x, r.computed, left - 1) } })) });
      }
      case 'union':
        return node({ any: r.children.map((c) => rewrite(type, c, left)) });
      case 'intersection':
        return node({ all: r.children.map((c) => rewrite(type, c, left)) });
      case 'exclusion':
        throw new Error(`rebac: an exclusion on ${type} has no row level security form`);
    }
  };
  return named(t, name, budget);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function refuse(path: string, what: string): never {
  throw new AuthzConfigError(`${REBAC_RLS_PLAN_OP}: ${path} ${what}`);
}

function text(v: unknown, path: string): string {
  if (typeof v !== 'string' || v === '') refuse(path, 'must be a non-empty string');
  return v;
}

function fields(v: unknown, keys: readonly string[], path: string): Record<string, unknown> {
  if (!isRecord(v)) refuse(path, 'must be an object');
  for (const k of Object.keys(v)) if (!keys.includes(k)) refuse(`${path}.${k}`, 'is not a known key');
  return v;
}

function list(v: unknown, path: string): RebacRlsExpr[] {
  if (!Array.isArray(v)) refuse(path, 'must be an array');
  const items: unknown[] = v;
  // Array.from visits holes, which map would skip: a hole fails the parse here instead of reaching apply() as undefined.
  return Array.from(items, (item, i) => parseRebacRlsExpr(item, `${path}[${i}]`));
}

/**
 * The term as `rebacRlsExpr` builds it, checked node by node: a plan hands its args over as `unknown`.
 * @throws AuthzConfigError naming the path of the first malformed node (`any[1].tuples`)
 */
export function parseRebacRlsExpr(args: unknown, path = ''): RebacRlsExpr {
  const here = path === '' ? 'args' : path;
  const at = (key: string): string => (path === '' ? key : `${path}.${key}`);
  if (!isRecord(args)) refuse(here, 'must be an object');
  const entries = Object.entries(args);
  if (entries.length !== 1) refuse(here, 'must have exactly one of tuples, arrow, any, all');
  const [[kind, value]] = entries;
  switch (kind) {
    case 'tuples':
      return { tuples: text(value, at('tuples')) };
    case 'any':
      return { any: list(value, at('any')) };
    case 'all':
      return { all: list(value, at('all')) };
    case 'arrow': {
      const { tupleset, type, expr } = fields(value, ['tupleset', 'type', 'expr'], at('arrow'));
      return { arrow: { tupleset: text(tupleset, at('arrow.tupleset')), type: text(type, at('arrow.type')), expr: parseRebacRlsExpr(expr, at('arrow.expr')) } };
    }
    default:
      return refuse(at(kind), 'is not a known key');
  }
}

// RLS has no request env to evaluate a caveat with: conditional tuples (caveat_key set) never hold.
function apply(e: RebacRlsExpr, where: IWhereBuilder<unknown>, ns: string, id: OuterColumn, row: RlsRow, next: () => number): void {
  if ('tuples' in e) {
    const t = row.from(AUTHZ_REBAC_TUPLE_TABLE, `authz_rt${next()}`);
    t.where('namespace', ns).whereColumn('object_id', '=', id).where('relation', e.tuples).whereNull('caveat_key');
    row.subjectKeyIn(t, 'subject_key');
    where.whereExist(t);
    return;
  }
  if ('arrow' in e) {
    const { tupleset, type, expr } = e.arrow;
    const p = row.from(AUTHZ_REBAC_TUPLE_TABLE, `authz_rp${next()}`);
    p.where('namespace', ns).whereColumn('object_id', '=', id).where('relation', tupleset).where('subject_type', type).where('subject_relation', '').whereNull('caveat_key');
    p.where(function () {
      apply(expr, this, type, outer('subject_id'), row, next);
    });
    where.whereExist(p);
    return;
  }
  const [parts, any] = 'any' in e ? [e.any, true] : [e.all, false];
  if (parts.length === 0) {
    where.where(!any);
    return;
  }
  where.where(function () {
    for (const part of parts) {
      const add = function (this: IWhereBuilder<unknown>) {
        apply(part, this, ns, id, row, next);
      };
      if (any) this.orWhere(add);
      else this.where(add);
    }
  });
}

/** `rebac.rls`: an RLS-only term; `.accessible()` never plans it, so the query-builder form refuses it. */
@Singleton()
@Injectable(PlanTermCompiler)
export class RebacRlsTerm extends PlanTermCompiler {
  readonly op = REBAC_RLS_PLAN_OP;

  apply(): void {
    throw new AuthzConfigError(`${REBAC_RLS_PLAN_OP} is a row level security term; list plans use rebac.tuples`);
  }

  applyRls(args: unknown, where: IWhereBuilder<unknown>, row: RlsRow): void {
    let n = 0;
    apply(parseRebacRlsExpr(args), where, row.type, outer(row.id), row, () => n++);
  }
}

const rebacOf = (model: AuthorizationModel): RebacModel => {
  if (!(model instanceof RebacModel)) throw new Error(`rebac: the domain's model '${model.name}' is not a RebacModel`);
  return model;
};

@Singleton()
@Injectable(RlsPlanSource)
export class RebacRlsPlanSource extends RlsPlanSource {
  readonly model = 'rebac';

  plan(model: AuthorizationModel, permission: PermissionDef, type: ResourceType): ModelListPlan {
    const m = rebacOf(model);
    const schema = m.schema();
    const support = rebacListSupport(schema, permission.name, type);
    if (support !== true) throw new Error(support.reason);
    const target = schema.targets.get(permission.name)!;
    const conditional = reachFind(schema, type, target.name, { relation: (rel) => rel.conditional.length > 0 });
    if (conditional !== undefined) throw new Error(`rebac: ${permission.name} on ${type} reaches the conditional relation ${conditional}, whose caveats read the request; the database has no request to read`);
    return { kind: 'terms', permit: [{ op: REBAC_RLS_PLAN_OP, args: rebacRlsExpr(schema, type, target.name, m.limit().maxDepth) }], deny: [] };
  }
}

/**
 * ReBAC's session keys: the principal's own and every userset key a relation names that holds it, within maxDepth - 1
 * hops. Without a request no caveat can be decided, so a conditional membership gives no key.
 */
@Singleton()
@Injectable(RlsSubjectKeys)
export class RebacRlsSubjectKeys extends RlsSubjectKeys {
  readonly model = 'rebac';

  async keys(model: AuthorizationModel, principal: Principal): Promise<readonly string[]> {
    const m = rebacOf(model);
    const schema = m.schema();
    const holders = rebacHolders(schema, m.store(), { type: principal.type, id: principal.id });
    const keys = new Set([subjectKey({ type: principal.type, id: principal.id })]);
    const sets = new Map<string, { readonly type: ResourceType; readonly relation: string }>();
    for (const ns of schema.namespaces.values()) for (const rel of ns.relations.values()) for (const s of rel.sets) sets.set(`${s.type}#${s.relation}`, s);
    for (const s of sets.values()) for (const id of await holders(s.type, s.relation, m.limit().maxDepth - 1)) keys.add(subjectKey({ object: { type: s.type, id }, relation: s.relation }));
    return [...keys];
  }
}
