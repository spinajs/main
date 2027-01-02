import type { CustomFieldInput, CustomFieldType, ICustomFieldOptions } from '@spinajs/custom-fields';
import { Schema } from '@spinajs/validation';

// Literals, because the compiler cannot read constants of another package into the published schemas.
export const KEY_PATTERN = '^[a-z][a-z0-9_]{0,62}$';
export const CHOICE_PATTERN = '^[a-z0-9_-]{1,64}$';
export const TYPE_NAMES = ['string', 'text', 'number', 'integer', 'boolean', 'date', 'datetime', 'enum', 'multi-enum'];

export const LABELS_SCHEMA = { type: 'object', additionalProperties: { type: 'string' }, description: 'Language code to text' };

export const OPTIONS_SCHEMA = {
  type: 'object',
  // Closed, because the options are stored as they come.
  additionalProperties: false,
  properties: {
    choices: {
      type: 'array',
      description: 'The allowed values of an enum or multi-enum field',
      items: { type: 'object', additionalProperties: false, required: ['value', 'labels'], properties: { value: { type: 'string', pattern: CHOICE_PATTERN }, labels: LABELS_SCHEMA } },
    },
    minLength: { type: 'integer', minimum: 0 },
    maxLength: { type: 'integer', minimum: 0 },
    min: { type: 'number' },
    max: { type: 'number' },
  },
};

const FIELD_PROPERTIES = {
  key: { type: 'string', pattern: KEY_PATTERN },
  type: { type: 'string', enum: TYPE_NAMES },
  labels: { ...LABELS_SCHEMA, minProperties: 1 },
  options: OPTIONS_SCHEMA,
  required: { type: 'boolean' },
  default: { description: 'A valid value of the type, null for none' },
  filterable: { type: 'boolean' },
  sortable: { type: 'boolean' },
  searchable: { type: 'boolean' },
  position: { type: 'integer', minimum: 0, maximum: 2147483647, description: 'Order in a form; a new field goes last without it' },
};

/** The body of POST /custom-fields/:entity. */
@Schema({ type: 'object', required: ['key', 'type', 'labels'], properties: FIELD_PROPERTIES })
export class CustomFieldInputDto implements CustomFieldInput {
  public key: string;
  public type: CustomFieldType;
  public labels: Record<string, string>;
  public options?: ICustomFieldOptions;
  public required?: boolean;
  public default?: unknown;
  public filterable?: boolean;
  public sortable?: boolean;
  public searchable?: boolean;
  public position?: number;

  constructor(data: CustomFieldInput) {
    Object.assign(this, data);
  }
}

/** The body of PATCH /custom-fields/:entity/:key; a member left out keeps its value. */
@Schema({ type: 'object', properties: { ...FIELD_PROPERTIES, force: { type: 'boolean', description: 'Delete the stored values when the new type cannot read them' } } })
export class CustomFieldChangeDto implements Partial<CustomFieldInput> {
  public key?: string;
  public type?: CustomFieldType;
  public labels?: Record<string, string>;
  public options?: ICustomFieldOptions;
  public required?: boolean;
  public default?: unknown;
  public filterable?: boolean;
  public sortable?: boolean;
  public searchable?: boolean;
  public position?: number;
  public force?: boolean;

  constructor(data: Partial<CustomFieldChangeDto>) {
    Object.assign(this, data);
  }
}
