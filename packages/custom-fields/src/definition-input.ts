import type { CustomFieldType, ICustomFieldOptions } from './types.js';

export interface CustomFieldInput {
  key: string;
  type: CustomFieldType;
  /** Language code to text; at least one. */
  labels: Record<string, string>;
  options?: ICustomFieldOptions;
  required?: boolean;
  /** A value in the form a client sends; `null` for none. */
  default?: unknown;
  filterable?: boolean;
  sortable?: boolean;
  searchable?: boolean;
  /** Default: after the last field. */
  position?: number;
}

/** What to change; a member left out keeps its value. A new `key` renames the field. */
export type CustomFieldChange = Partial<CustomFieldInput>;

export interface CustomFieldChangeOptions {
  /** Delete the stored values when the new type cannot read them. Without it such a change is refused. */
  force?: boolean;
}
