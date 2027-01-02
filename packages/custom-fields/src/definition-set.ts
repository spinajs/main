import type { CustomFieldDefinition } from './models/CustomFieldDefinition.js';
import { FIELD_TYPES, clientForm } from './types.js';

/** An insert must have every required field; an update checks only what it sets. */
export type CustomFieldsMode = 'insert' | 'update';

/** The value of `field` as the application reads it: the one in `stored`, by field key, else the default. */
export function fieldValue({ Key, Type, Default }: CustomFieldDefinition, stored: ReadonlyMap<string, unknown>): unknown {
  const type = FIELD_TYPES[Type];
  if (stored.has(Key)) return type.fromStored(stored.get(Key));
  return Default === null ? undefined : type.fromStored(type.toStored(Default));
}

/** The custom fields of one entity, as `CustomFieldDefinitions.of()` read them. */
export class CustomFieldDefinitionSet {
  protected readonly byKey: ReadonlyMap<string, CustomFieldDefinition>;

  constructor(
    public readonly entity: string,
    /** By `Position`, then `Key`. */
    public readonly fields: readonly CustomFieldDefinition[],
  ) {
    this.byKey = new Map(fields.map((f) => [f.Key, f]));
  }

  public get(key: string): CustomFieldDefinition | undefined {
    return this.byKey.get(key);
  }

  /** The fields that `valueOf` has a value for, by key, in the form a client reads. */
  public clientValues(valueOf: (field: CustomFieldDefinition) => unknown): Record<string, unknown> {
    const values = this.fields.map((f): [string, unknown] => [f.Key, clientForm(f.Type, valueOf(f))]);
    return Object.fromEntries(values.filter(([, value]) => value !== undefined && value !== null));
  }

  /** JSON schema of the values of a row, by key. */
  public valuesSchema(mode: CustomFieldsMode): Record<string, unknown> {
    const properties = Object.fromEntries(this.fields.map((f) => [f.Key, FIELD_TYPES[f.Type].schema(f.Options ?? {})]));
    const required = mode === 'insert' ? this.fields.filter((f) => f.Required).map((f) => f.Key) : [];
    return { type: 'object', additionalProperties: false, properties, required };
  }
}
