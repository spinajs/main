import type { CustomFieldDefinition } from './models/CustomFieldDefinition.js';
import { FIELD_TYPES } from './types.js';

/** An insert must have every required field; an update checks only what it sets. */
export type CustomFieldsMode = 'insert' | 'update';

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

  /** JSON schema of the values of a row, by key. */
  public valuesSchema(mode: CustomFieldsMode): Record<string, unknown> {
    const properties = Object.fromEntries(this.fields.map((f) => [f.Key, FIELD_TYPES[f.Type].schema(f.Options ?? {})]));
    const required = mode === 'insert' ? this.fields.filter((f) => f.Required).map((f) => f.Key) : [];
    return { type: 'object', additionalProperties: false, properties, required };
  }
}
