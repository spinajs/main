import type { CustomFieldDefinition } from './models/CustomFieldDefinition.js';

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
}
