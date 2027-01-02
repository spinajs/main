import { OrmException } from './exceptions.js';
import { RawQuery } from './builders/raw.js';
import { RelationType } from './interfaces.js';
import type { IDehydrateOptions } from './interfaces.js';
import type { ModelBase } from './model.js';
import { SingleRelation } from './relation-objects.js';
import type { Relation } from './relation-objects.js';

export abstract class ModelDehydrator {
  public abstract dehydrate(model: ModelBase, options?: IDehydrateOptions): any;
}

export class StandardModelDehydrator extends ModelDehydrator {
  public dehydrate(model: ModelBase, options?: IDehydrateOptions) {
    const obj = {};
    const relByForeignKey = new Map([...model.ModelDescriptor!.Relations.values()].filter((r) => r.Type === RelationType.One).map((r) => [r.ForeignKey, r]));

    model.ModelDescriptor!.Columns?.forEach((c) => {
      if (c.Ignore) {
        return;
      }

      // Only the omit list decides, and `@Hidden()` rides in on it ( model.ts appends
      // `descriptor.Hidden` to `omit` for both dehydrate entry points ), so a foreign key a model
      // does not want to hand out is hidden the same way any other column is.
      //
      // A relation's foreign key USED to be skipped here, on the assumption that the relation
      // itself carries the link. It does not always: `dehydrate()` emits no relations at all, and
      // `dehydrateWithRelations()` emits one only when it is populated - so an unpopulated
      // relation dropped the association from the payload entirely. The column is a real,
      // documented column ( the schema generator publishes it, since it is in `Columns` ), and a
      // consumer needs it to write the row back.
      if (options?.omit && options?.omit.indexOf(c.Name) !== -1) {
        return;
      }

      // A foreign key can live in the RELATION rather than in its own column: `owner.attach(child)` points
      // the child's relation at the owner and leaves the child's column empty until the INSERT reads the
      // target's join column. A model answered before that has the whole link in the relation.
      const relation = relByForeignKey.get(c.Name);
      const own = (model as any)[c.Name];
      const val = (own === null || own === undefined) && relation ? ((model as any)[relation.Name]?.Value?.[relation.PrimaryKey] ?? own) : own;

      // A virtual column is a filter-only property with no column behind it ( `@Filterable` on a
      // property the table does not have ). It has nothing to emit unless the instance carries a
      // value ( an aggregate ), and it must never be the reason a real row fails to dehydrate.
      if (c.Virtual && (val === null || val === undefined)) {
        return;
      }

      if (!c.PrimaryKey && !c.Nullable && !options?.ignoreNullable && (val === null || val === undefined || val === '')) {
        // filled by the database on insert, unknown here until `refresh()`
        if (val === undefined && c.DefaultValue instanceof RawQuery) {
          return;
        }

        throw new OrmException(`Field ${c.Name} cannot be null`);
      }

      const v = c.Converter ? c.Converter.toDB(val, model, c, model.ModelDescriptor!.Converters.get(c.Name)?.Options, options) : val;
      if (!skipsValue(v, options)) {
        (obj as any)[c.Name] = v;
      }
    });

    if (model.ModelDescriptor!.TableMissing) {
      readColumns(model, obj, options);
    }

    readComputed(model, obj, options);

    for (const name of model._alsoOutput ?? []) {
      const v: unknown = Reflect.get(model, name);
      if (!options?.omit?.includes(name) && !skipsValue(v, options)) {
        Reflect.set(obj, name, v);
      }
    }

    return obj;
  }
}

/**
 * The descriptor of a model whose table was missing at boot knows only the declared columns, so the row's other
 * columns are found as the model's own keys; joined or aliased columns and fields the application set are among them.
 */
function readColumns(model: ModelBase, obj: object, options?: IDehydrateOptions): void {
  const descriptor = model.ModelDescriptor!;
  // the column loop decided every declared one, `@Ignore()` and virtual columns included; a junction row is no column
  const declared = new Set([...descriptor.Columns.map((c) => c.Name), ...descriptor.JunctionModelProperties.map((j) => j.Name)]);
  for (const key of Object.keys(model)) {
    // ModelBase keeps its own state ( container, snapshot, defaults ) in `_`-prefixed fields.
    if (key.startsWith('_') || declared.has(key) || descriptor.Relations.has(key) || options?.omit?.includes(key)) {
      continue;
    }

    const v: unknown = Reflect.get(model, key);
    if (typeof v !== 'function' && !skipsValue(v, options)) {
      Reflect.set(obj, key, v);
    }
  }
}

/** A column of the same name wins, also one that is skipped. */
function readComputed(model: ModelBase, obj: object, options?: IDehydrateOptions): void {
  const descriptor = model.ModelDescriptor!;
  for (const [name, computed] of descriptor.ComputedProperties) {
    if (Reflect.has(obj, name) || descriptor.Columns?.some((c) => c.Name === name) || options?.omit?.includes(name)) {
      continue;
    }

    const v = computed.dehydrate(model);
    if (v !== undefined && !skipsValue(v, options)) {
      Reflect.set(obj, name, v);
    }
  }
}

function skipsValue(v: unknown, options?: IDehydrateOptions): boolean {
  return (!!options?.skipNull && v === null) || (!!options?.skipUndefined && v === undefined) || (!!options?.skipEmptyArray && Array.isArray(v) && v.length === 0);
}

/** A populated relation member still to dehydrate, and where its object goes. */
interface IPendingMember {
  model: ModelBase;
  options: IDehydrateOptions;
  place: (data: unknown) => void;
  owner: ModelBase;
  relation: string;
}

/** Popped after a member's subtree: the member is no longer on the current path. */
interface ILeaveStep {
  leave: ModelBase;
}

type IPendingStep = IPendingMember | ILeaveStep;

/** True when the class or the instance replaces `dehydrateWithRelations()`, as `UserBase` does to filter its metadata. */
function overridesDehydrate(model: ModelBase): boolean {
  let standard: unknown;
  for (let proto: object | null = Object.getPrototypeOf(model); proto !== null; proto = Object.getPrototypeOf(proto)) {
    if (Object.prototype.hasOwnProperty.call(proto, 'dehydrateWithRelations')) {
      standard = Reflect.get(proto, 'dehydrateWithRelations');
    }
  }
  return model.dehydrateWithRelations !== standard;
}

export class StandardModelWithRelationsDehydrator extends StandardModelDehydrator {
  // An explicit stack, not recursion: a deep tree (a long parent chain) overflowed the call stack.
  public dehydrate(model: ModelBase<unknown>, options?: IDehydrateOptions): any {
    const root = {};
    const pending: IPendingStep[] = [];
    // A subclass that post-processes dehydrate() must see every nested model, so its tree recurses as before.
    const ownWalk = this.dehydrate === StandardModelWithRelationsDehydrator.prototype.dehydrate;
    // The ORM wires back-references itself (a populated child's parent relation), so a cycle is a real input.
    const onPath = new Set<ModelBase>([model]);
    this.dehydrateNode(model, options, root, pending);

    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if ('leave' in next) {
        onPath.delete(next.leave);
        continue;
      }

      const { model: member, options: parentOptions, place } = next;
      if (onPath.has(member)) {
        throw new OrmException(`dehydrateWithRelations(): ${next.owner.constructor.name}.${next.relation} leads back to ${member.constructor.name}, a model it is nested in (a populated back-reference); omit that relation`);
      }

      // A member that dehydrates its own way, or with another dehydrator, is asked as before; only its subtree recurses.
      if (!ownWalk || overridesDehydrate(member) || member.Container.resolve(StandardModelWithRelationsDehydrator).constructor !== this.constructor) {
        place(member.dehydrateWithRelations({ ...parentOptions, omit: [] }));
        continue;
      }

      const obj = {};
      place(obj);
      onPath.add(member);
      pending.push({ leave: member });
      this.dehydrateNode(member, { ...parentOptions, omit: [...(member.ModelDescriptor?.Hidden ?? [])] }, obj, pending);
    }

    return root;
  }

  /** Fills `obj` with the model's columns and queues its populated relation members, first member on top. */
  protected dehydrateNode(model: ModelBase, options: IDehydrateOptions | undefined, obj: Record<string, unknown>, pending: IPendingStep[]): void {
    Object.assign(obj, super.dehydrate(model, options));
    const relArr = [...model.ModelDescriptor!.Relations.values()];
    const members: IPendingMember[] = [];

    for (const val of relArr) {
      if (options?.omit && options?.omit.indexOf(val.Name) !== -1) {
        continue;
      }

      if (val.Type === RelationType.One) {
        const related: ModelBase | undefined = Reflect.get(model, val.Name)?.Value;
        if (related) {
          // set now so the key keeps its place among the relations
          obj[val.Name] = undefined;
          members.push({ model: related, options: options ?? {}, place: (data) => (obj[val.Name] = data), owner: model, relation: val.Name });
        } else if (obj[val.Name] instanceof SingleRelation) {
          // `@Filterable` on a `@BelongsTo` property creates a Virtual column whose value
          // is the raw SingleRelation wrapper. When the relation is not populated that
          // wrapper ends up in the output and causes a circular-reference JSON error
          // (_owner → model → relation → _owner). Remove it unconditionally — the FK
          // column is already present under its own name.
          delete obj[val.Name];
        }

        // An unpopulated relation writes NOTHING. It used to fall back to the raw foreign key
        // under the RELATION's name, which gave one key two types - the related model when
        // `populate()` had run, a bare number when it had not - decided per query by `include`.
        // No JSON schema can describe that, and the generator does not try: it publishes the
        // relation as its target model, so the fallback made a documented object arrive as an
        // integer and any client validating the response rejected it.
        //
        // The link is not lost. The foreign key column is dehydrated like any other column above,
        // which is the honest place for it: one name, one type, always present.
      } else {
        const list: Relation<ModelBase, any, typeof ModelBase> | undefined = Reflect.get(model, val.Name);
        if (list) {
          const out: unknown[] = [];
          obj[val.Name] = out;
          [...list].forEach((x, i) => members.push({ model: x, options: options ?? {}, place: (data) => (out[i] = data), owner: model, relation: val.Name }));
        }
      }
    }

    for (let i = members.length - 1; i >= 0; i--) {
      pending.push(members[i]);
    }
  }
}
