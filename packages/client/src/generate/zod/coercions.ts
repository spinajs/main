import { child, type Location } from './diagnostics.js';
import { isJson, refsIn, type Json, type SchemaGraph } from './refs.js';

// The draft-07 keywords and annotations, Ajv's `nullable`, and the plugin keywords the emitter maps. Any other key is a
// keyword the server's Ajv does not know, such as one an app adds in `createAppAjv()`.
export const KNOWN = new Set([
  '$id', '$schema', '$ref', '$comment', '$defs', 'definitions', 'title', 'description', 'default', 'examples', 'readOnly', 'writeOnly', 'deprecated',
  'contentMediaType', 'contentEncoding', 'type', 'nullable', 'enum', 'const', 'format', 'multipleOf', 'maximum', 'exclusiveMaximum', 'minimum',
  'exclusiveMinimum', 'maxLength', 'minLength', 'pattern', 'items', 'additionalItems', 'maxItems', 'minItems', 'uniqueItems', 'contains', 'maxProperties',
  'minProperties', 'required', 'properties', 'patternProperties', 'additionalProperties', 'dependencies', 'propertyNames', 'if', 'then', 'else', 'allOf',
  'anyOf', 'oneOf', 'not', '$merge', '$patch', 'range', 'exclusiveRange', 'transform', 'regexp', 'uniqueItemProperties',
]);

const ANNOTATIONS = new Set(['$id', '$schema', '$comment', '$defs', 'definitions', 'title', 'description', 'default', 'examples', 'readOnly', 'writeOnly', 'deprecated']);

const rules = (schema: Json): string[] => Object.keys(schema).filter((k) => KNOWN.has(k) && !ANNOTATIONS.has(k));

// Keywords of a union member that change nothing in the value but what its `type` and the one of its items convert.
const PLAIN = new Set([
  'type', 'nullable', 'enum', 'const', 'format', 'multipleOf', 'maximum', 'exclusiveMaximum', 'minimum', 'exclusiveMinimum', 'maxLength', 'minLength', 'pattern', 'range',
  'exclusiveRange', 'regexp', 'items', 'maxItems', 'minItems', 'uniqueItems',
]);

// What Ajv runs in turn on the value of a node, before the node's other keywords.
const TURN = ['$merge', '$patch', '$ref', 'allOf'];
// Keywords that read the value the ones above left, and keywords that read items or properties after they were converted.
const VALUE_READERS = ['not', 'if'];
const INSIDE_READERS = ['contains', 'uniqueItems', 'uniqueItemProperties', 'dependencies', 'patternProperties'];

// Merge patches resolving to further merge patches: past this depth the chain is cut with ZOD003.
export const MAX_MERGE_DEPTH = 8;

/** The types of a node, `nullable` included. */
export function typesOf(schema: Json): string[] {
  const declared: unknown[] = Array.isArray(schema.type) ? schema.type : [schema.type];
  const types = declared.filter((t): t is string => typeof t === 'string');
  return schema.nullable === true && types.length > 0 && !types.includes('null') ? [...types, 'null'] : types;
}

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const valuesOf = (value: unknown): unknown[] => (isJson(value) ? Object.values(value) : []);
const isScalar = (value: unknown): boolean => value === null || typeof value !== 'object';
const plain = (schema: Json): boolean => rules(schema).every((k) => PLAIN.has(k)) && isScalar(schema.const) && listOf(schema.enum).every(isScalar);

// A union member without a type takes whatever the ones before it left, an infinity too, unless it fixes the values.
const untypedPlain = (schema: Json, slot: boolean): boolean => !('items' in schema) && (slot || 'const' in schema || 'enum' in schema);

const only = (schema: Json, keys: string[]): Json => Object.fromEntries(Object.entries(schema).filter(([k]) => keys.includes(k)));

interface Below {
  schema: unknown;
  owner: string;
  ref?: string;
  merged?: boolean;
}

/**
 * What Ajv's `coerceTypes` does to a value while it validates it. Ajv converts in place, so a keyword reads what the
 * keywords before it converted; zod hands every check the value as it came. This class finds the nodes where that
 * makes a difference (`unfollowed`), and says what a union member leaves for the next one (`union`).
 */
export class Coercions {
  constructor(
    private readonly graph: SchemaGraph,
    /** What the `$merge` and `$patch` of a schema resolve to. */
    private readonly merged: (schema: Json, owner: string) => unknown[],
  ) {}

  /** Whether validating a value may convert it or something in it. */
  public converts(schema: unknown, owner: string): boolean {
    return this.reaches(schema, owner, (s) => typesOf(s).some((t) => t !== 'object'));
  }

  /** Whether the schemas that run before a node's own keywords convert something. */
  public earlier(schema: Json, owner: string): boolean {
    return this.converts(only(schema, TURN), owner);
  }

  /** Whether `test` holds for a schema or one below it, behind any reference. */
  public reaches(schema: unknown, owner: string, test: (schema: Json, owner: string) => boolean, seen = new Set<string>(), merges = 0): boolean {
    if (!isJson(schema)) return false;
    return (
      test(schema, owner) ||
      this.below(schema, owner).some((next) => {
        if ((next.ref !== undefined && seen.has(next.ref)) || (next.merged && merges >= MAX_MERGE_DEPTH)) return false;
        if (next.ref !== undefined) seen.add(next.ref);
        return this.reaches(next.schema, next.owner, test, seen, merges + (next.merged ? 1 : 0));
      })
    );
  }

  private below(schema: Json, owner: string): Below[] {
    const one = [schema.not, schema.if, schema.then, schema.else, schema.additionalItems, schema.contains, schema.additionalProperties, ...(Array.isArray(schema.items) ? (schema.items as unknown[]) : [schema.items])];
    const many = [...listOf(schema.anyOf), ...listOf(schema.oneOf), ...listOf(schema.allOf), ...valuesOf(schema.dependencies), ...valuesOf(schema.properties), ...valuesOf(schema.patternProperties)];
    const target = this.target(schema, owner);
    return [
      ...[...one, ...many].map((s): Below => ({ schema: s, owner })),
      ...this.merged(schema, owner).map((s): Below => ({ schema: s, owner, merged: true })),
      ...(target ? [{ schema: target.schema, owner: target.owner, ref: target.key }] : []),
    ];
  }

  private target(schema: Json, owner: string): { schema: unknown; owner: string; key: string } | undefined {
    return typeof schema.$ref === 'string' ? this.graph.get(this.graph.resolve(schema.$ref, owner) ?? '') : undefined;
  }

  /**
   * What Ajv leaves of a value once `schema` ran on it, as the code of a function: '' when it changes nothing, undefined
   * for a schema that is not plain. `slot`: of an item or a property, which keeps the value when no conversion fits.
   */
  public carried(schema: unknown, owner: string, slot = false): string | undefined {
    if (!isJson(schema)) return undefined;
    const target = this.target(schema, owner);
    // Ajv compiles a target that holds a reference apart: it converts its own variable, not the one the next member reads.
    if (target) return rules(schema).length === 1 && refsIn(target.schema).length === 0 ? this.carried(target.schema, target.owner, slot) : undefined;
    const types = typesOf(schema);
    if (!plain(schema) || types.includes('object')) return undefined;
    if (types.length === 0) return untypedPlain(schema, slot) ? '' : undefined;
    const item = types.includes('array') && schema.items !== undefined ? this.carried(schema.items, owner, true) : '';
    return item === undefined ? undefined : `${slot ? 'coerceSlot' : 'coerceLocal'}(${JSON.stringify(types)}${item && `, ${item}`})`;
  }

  /**
   * What each member of an `anyOf` or `oneOf` leaves for the next one, as `carried` gives it; undefined when one is not
   * plain. One member may be an object: no other member takes an object, so what it converts inside is read by none.
   */
  public union(members: unknown[], owner: string): string[] | undefined {
    const left = members.map((m) => this.carried(m, owner) ?? this.objectMember(m, owner));
    const objects = members.filter((m) => this.objectMember(m, owner) !== undefined).length;
    return objects <= 1 && left.every((code): code is string => code !== undefined) ? left : undefined;
  }

  private objectMember(schema: unknown, owner: string, compiled = false, depth = 0): string | undefined {
    if (!isJson(schema) || depth > MAX_MERGE_DEPTH) return undefined;
    const target = this.target(schema, owner);
    if (target) return rules(schema).length === 1 ? this.objectMember(target.schema, target.owner, compiled || refsIn(target.schema).length > 0, depth + 1) : undefined;
    if (rules(schema).join() === 'allOf') return listOf(schema.allOf).every((m) => this.objectMember(m, owner, compiled, depth + 1) === '') ? '' : undefined;
    const types = typesOf(schema);
    if (!types.includes('object') || types.some((t) => t !== 'object' && t !== 'null')) return undefined;
    return types.length === 1 || compiled ? '' : `coerceLocal(${JSON.stringify(types)})`;
  }

  /** The keyword of a node that reads a value another schema converted, where the generated schema cannot follow Ajv. */
  public unfollowed(schema: Json, at: Location): Location | undefined {
    const owner = at.schema;
    const reader = this.reader(schema, owner);
    if (reader) return child(at, reader);
    // A member left unchecked would make a second one match, or hand on another value than Ajv.
    const loose = (member: unknown): boolean => this.reaches(member, owner, (s, o) => this.reader(s, o) !== undefined);
    if (listOf(schema.oneOf).some(loose)) return child(at, 'oneOf');
    const parts = rules(schema).length - 1 + Math.max(1, listOf(schema.allOf).length);
    const turn = TURN.find((k) => k in schema && parts > 1 && (loose(only(schema, [k])) || this.handsOnOther(only(schema, [k]), owner)));
    return turn === undefined ? undefined : child(at, turn);
  }

  // Ajv leaves what the last member of a oneOf made; and it converts its own variable in a schema it compiles apart.
  private handsOnOther(part: Json, owner: string): boolean {
    return this.reaches(part, owner, (s, o) => {
      const target = this.target(s, o);
      const apart = target !== undefined && refsIn(target.schema).length > 0 && this.objectMember(target.schema, target.owner) === undefined;
      return (apart || 'oneOf' in s) && this.converts(s, o);
    });
  }

  private reader(schema: Json, owner: string): string | undefined {
    const value = this.converts(only(schema, [...VALUE_READERS, 'then', 'else', ...TURN]), owner);
    const inside = this.converts({ ...schema, type: undefined, nullable: undefined }, owner);
    const unread: Record<string, boolean> = { uniqueItems: this.carried(schema.items, owner) !== undefined, dependencies: !valuesOf(schema.dependencies).some(isJson) };
    const reader = VALUE_READERS.find((k) => value && k in schema) ?? INSIDE_READERS.find((k) => inside && k in schema && !unread[k]);
    if (reader) return reader;
    const union = ['anyOf', 'oneOf'].find((k) => listOf(schema[k]).some((m) => this.converts(m, owner)) && (rules(schema).length > 1 || !this.union(listOf(schema[k]), owner)));
    // The type of the node converts too, after or before the schemas in turn.
    return union ?? (typesOf(schema).some((t) => t !== 'object') && this.earlier(schema, owner) ? TURN.find((k) => k in schema) : undefined);
  }
}
