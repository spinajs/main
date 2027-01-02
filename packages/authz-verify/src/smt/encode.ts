import { parseSubjectTypeRef } from '@spinajs/authz-ir';
import type { ObjectRef, ParsedSubjectType, PolicyIR, RelationDef, RelationName, Rewrite, TupleSubjectRef, TypeName } from '@spinajs/authz-ir';
import type { Permission } from '@spinajs/authz';

import type { WitnessTuple } from '../witness.js';
import { COMPANION, CaveatEncoder } from './caveats.js';
import type { ContextModel } from './caveats.js';
import { Unsupported, and, not, or } from './formula.js';
import type { Formula } from './formula.js';
import type { Universe } from './universe.js';

export interface EncodeOptions {
  /** Tuple hops a check follows, as the evaluator's `maxDepth`. */
  readonly maxDepth: number;
  /** Tuples the query rules out (`onlyVia`, `never`) are constant false. */
  readonly admit?: (t: WitnessTuple) => boolean;
}

const label = (o: ObjectRef): string => `${o.type}:${o.id}`;
const subjectLabel = (s: TupleSubjectRef): string => `${label(s)}${s.relation === undefined ? '' : `#${s.relation}`}${s.caveat === undefined ? '' : `[${s.caveat.name}]`}`;
const notDefined = (type: TypeName, name: RelationName): Unsupported => new Unsupported(`${type}#${name} is not defined in the IR`);

/**
 * The checks of a `PolicyIR` over a finite universe as boolean formulas: one variable per possible tuple, one
 * definition per (object, relation, depth). Hops go one depth deeper and stop at `maxDepth`, so recursive rewrites
 * are well-founded; a computed cycle within one depth is cut to false, as the evaluator cuts it.
 */
export class Encoder {
  /** Variable name to the tuple it stands for. */
  readonly tuples = new Map<string, WitnessTuple>();
  /** Definition name to its formula. */
  readonly defs = new Map<string, Formula>();
  /** Column relations: their variables per object, at most one of which holds. */
  readonly columns = new Map<string, string[]>();
  /** The caveats the checks read, over one request context. */
  readonly caveats: CaveatEncoder;
  private readonly building = new Set<string>();
  /** The companion types whose variable a marked relation reads. */
  private readonly holding = new Set<TypeName>();

  constructor(
    readonly ir: PolicyIR,
    readonly universe: Universe,
    private readonly options: EncodeOptions,
  ) {
    this.caveats = new CaveatEncoder(ir, universe.principal.type, universe.actor?.type);
  }

  /** The companions a model gives the principal: one per type whose variable holds, as the universe names it. */
  companionsOf(model: ContextModel): ObjectRef[] {
    return this.companionVariables()
      .filter((name) => model.holds.has(name))
      .map((name) => name.slice(COMPANION.length))
      .map((type) => this.universe.companions?.find((c) => c.type === type) ?? { type, id: `${type}~companion` });
  }

  /** The companion variables the formulas read, for the clause that blocks a rejected model. */
  companionVariables(): string[] {
    return [...new Set([...this.caveats.companionVariables(), ...[...this.holding].map((type) => `${COMPANION}${type}`)])].sort();
  }

  /** The principal is allowed `permission` on the resource. */
  check(permission: Permission): Formula {
    if (!Object.hasOwn(this.ir.permissions, permission)) return false;
    const b = this.ir.permissions[permission];
    return b.type === this.universe.resource.type ? this.node(this.universe.resource, b.relation, 0) : false;
  }

  /** `object` is `ancestor` or lies below it along `ir.principal.ancestry`, within `maxDepth` hops. */
  under(object: ObjectRef, ancestor: ObjectRef, depth = 0): Formula {
    if (label(object) === label(ancestor)) return true;
    const rel = Object.hasOwn(this.ir.types, object.type) ? this.ir.types[object.type].relations[this.ir.principal.ancestry] : undefined;
    if (rel === undefined || depth >= this.options.maxDepth) return false;
    const key = `a:${label(object)}<${label(ancestor)}@${depth}`;
    if (!this.defs.has(key)) {
      const parents = rel.allowed.map(parseSubjectTypeRef).filter((a) => a.relation === undefined && !a.wildcard && a.caveat === undefined && Object.hasOwn(this.universe.objects, a.type));
      this.defs.set(key, or(...parents.flatMap((a) => this.universe.objects[a.type].map((y) => and(this.tuple(object, this.ir.principal.ancestry, y), this.under(y, ancestor, depth + 1))))));
    }
    return { var: key };
  }

  /** At-most-one constraints of column relations, and the `setsWithin` rule of every subject-set tuple. */
  constraints(): Formula[] {
    const out: Formula[] = [];
    // A copy: under() adds the parent tuples it reads, column tuples among them, so the at-most-one loop runs after it.
    for (const [name, t] of [...this.tuples]) out.push(...this.within(name, t));
    for (const vars of this.columns.values()) for (let i = 0; i < vars.length; i++) for (let j = i + 1; j < vars.length; j++) out.push(not(and({ var: vars[i] }, { var: vars[j] })));
    return out;
  }

  /** The tuple stands only where every object of a `setsWithin` type above its set lies above its object too. */
  private within(name: string, t: WitnessTuple): Formula[] {
    if (t.subject.relation === undefined || !Object.hasOwn(this.ir.types, t.object.type)) return [];
    const relations = this.ir.types[t.object.type].relations;
    const types = Object.hasOwn(relations, t.relation) ? (relations[t.relation].setsWithin ?? []) : [];
    const set: ObjectRef = { type: t.subject.type, id: t.subject.id };
    const out: Formula[] = [];
    for (const type of types) {
      for (const top of Object.hasOwn(this.universe.objects, type) ? this.universe.objects[type] : []) out.push(or(not({ var: name }), not(this.under(set, top)), this.under(t.object, top)));
    }
    return out;
  }

  private tuple(object: ObjectRef, relation: RelationName, subject: TupleSubjectRef): Formula {
    const t: WitnessTuple = { object, relation, subject };
    if (this.options.admit !== undefined && !this.options.admit(t)) return false;
    const name = `t:${label(object)}#${relation}@${subjectLabel(subject)}`;
    if (!this.tuples.has(name)) {
      this.tuples.set(name, t);
      if (this.ir.types[object.type].relations[relation].source.kind === 'column') {
        const key = `${label(object)}#${relation}`;
        this.columns.set(key, [...(this.columns.get(key) ?? []), name]);
      }
    }
    return { var: name };
  }

  private node(object: ObjectRef, name: RelationName, depth: number): Formula {
    if (depth > this.options.maxDepth) return false;
    const key = `n:${label(object)}#${name}@${depth}`;
    if (this.defs.has(key)) return { var: key };
    if (this.building.has(key)) return false;
    this.building.add(key);
    try {
      const type = Object.hasOwn(this.ir.types, object.type) ? this.ir.types[object.type] : undefined;
      let f: Formula = false;
      if (type !== undefined && Object.hasOwn(type.permissions, name)) f = this.rewrite(object, name, type.permissions[name], depth);
      else if (type !== undefined && Object.hasOwn(type.relations, name)) f = this.stored(object, name, depth);
      else throw notDefined(object.type, name);
      this.defs.set(key, f);
      return { var: key };
    } finally {
      this.building.delete(key);
    }
  }

  private rewrite(object: ObjectRef, self: RelationName, r: Rewrite, depth: number): Formula {
    if ('this' in r) return this.stored(object, self, depth);
    if ('computed' in r) return this.node(object, r.computed, depth);
    if ('tupleToUserset' in r) return this.arrow(object, r.tupleToUserset.tupleset, r.tupleToUserset.computed, depth);
    if ('union' in r) return or(...r.union.map((c) => this.rewrite(object, self, c, depth)));
    if ('intersection' in r) return and(...r.intersection.map((c) => this.rewrite(object, self, c, depth)));
    if ('exclusion' in r) return and(this.rewrite(object, self, r.exclusion.base, depth), not(this.rewrite(object, self, r.exclusion.subtract, depth)));
    if ('priority' in r) return this.priority(object, self, r.priority, depth);
    if ('caveat' in r) return and(this.caveats.formula(r.caveat), this.rewrite(object, self, r.of, depth));
    throw new Unsupported(`opaque ${r.opaque}`);
  }

  /** First-applicable: entry i decides when its `when` holds and no earlier one does. */
  private priority(object: ObjectRef, self: RelationName, entries: ReadonlyArray<{ when: Rewrite; then: 'permit' | 'deny' }>, depth: number): Formula {
    const permits: Formula[] = [];
    const earlier: Formula[] = [];
    for (const e of entries) {
      const w = this.rewrite(object, self, e.when, depth);
      if (e.then === 'permit') permits.push(and(w, ...earlier.map(not)));
      earlier.push(w);
    }
    return or(...permits);
  }

  private stored(object: ObjectRef, name: RelationName, depth: number): Formula {
    const rel = this.ir.types[object.type].relations[name];
    if (rel === undefined) throw notDefined(object.type, name);
    return or(...rel.allowed.map(parseSubjectTypeRef).map((a) => this.subject(object, name, rel, a, depth)));
  }

  /**
   * One allowed subject type of a stored relation: the principal directly, by wildcard, itself, or through a
   * subject set. A caveated subject type is a conditional tuple whose caveat reads the request context.
   */
  private subject(object: ObjectRef, name: RelationName, rel: RelationDef, a: ParsedSubjectType, depth: number): Formula {
    const { caveat, when } = this.conditional(a);
    const holders = this.holders(rel).filter((h) => h.ref.type === a.type);
    if (rel.source.kind === 'self') return a.caveat === undefined && a.relation === undefined && !a.wildcard && a.type === object.type && or(...holders.filter((h) => label(h.ref) === label(object)).map((h) => h.present));
    if (rel.source.kind === 'column' && (a.caveat !== undefined || a.relation !== undefined || a.wildcard)) return false;
    if (a.relation !== undefined) {
      if (!Object.hasOwn(this.ir.types, a.type)) throw notDefined(a.type, a.relation);
      return or(...this.universe.objects[a.type].map((y) => and(this.tuple(object, name, { ...y, relation: a.relation, ...caveat }), when, this.node(y, a.relation!, depth + 1))));
    }
    if (a.wildcard) return and(this.tuple(object, name, { type: a.type, id: '*', ...caveat }), when, or(...holders.map((h) => h.present)));
    return or(...holders.map((h) => and(this.tuple(object, name, { ...h.ref, ...caveat }), when, h.present)));
  }

  /** Who a stored subject of the relation stands for: the principal, and on a relation marked `companionsHold` each companion while the model gives it. */
  private holders(rel: RelationDef): Array<{ ref: ObjectRef; present: Formula }> {
    const companions = rel.companionsHold === true ? (this.universe.companions ?? []) : [];
    for (const c of companions) this.holding.add(c.type);
    return [{ ref: this.universe.principal, present: true }, ...companions.map((c) => ({ ref: c, present: { var: `${COMPANION}${c.type}` } }))];
  }

  /** The caveat a conditional subject type puts on its tuples, and the formula it adds. */
  private conditional(a: ParsedSubjectType): { caveat: { caveat?: { name: string } }; when: Formula } {
    return a.caveat === undefined ? { caveat: {}, when: true } : { caveat: { caveat: { name: a.caveat } }, when: this.caveats.formula(a.caveat, true) };
  }

  private arrow(object: ObjectRef, tupleset: RelationName, computed: RelationName, depth: number): Formula {
    const rel = this.ir.types[object.type].relations[tupleset];
    if (rel === undefined) throw notDefined(object.type, tupleset);
    const out: Formula[] = [];
    for (const a of rel.allowed.map(parseSubjectTypeRef)) {
      if (a.relation !== undefined || a.wildcard || !Object.hasOwn(this.ir.types, a.type)) continue;
      if (rel.source.kind === 'self') {
        if (a.type === object.type && a.caveat === undefined) out.push(this.node(object, computed, depth + 1));
        continue;
      }
      if (rel.source.kind === 'column' && a.caveat !== undefined) continue;
      const { caveat, when } = this.conditional(a);
      for (const y of this.universe.objects[a.type]) out.push(and(this.tuple(object, tupleset, { ...y, ...caveat }), when, this.node(y, computed, depth + 1)));
    }
    return or(...out);
  }
}
