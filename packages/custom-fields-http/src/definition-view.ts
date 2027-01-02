import { FIELD_TYPES } from '@spinajs/custom-fields';
import type { CustomFieldDefinition, CustomFieldType, ICustomFieldOptions } from '@spinajs/custom-fields';
import { DI } from '@spinajs/di';
import { SCHEMAS } from '@spinajs/validation';
import { columnOf } from './column.js';
import { LABELS_SCHEMA, OPTIONS_SCHEMA, TYPE_NAMES } from './dto.js';

export interface ICustomFieldChoiceView {
  value: string;
  label: string;
}

/** A definition as the routes answer it: what a form and a list need to show the field. */
export interface ICustomFieldDefinitionView {
  key: string;
  type: CustomFieldType;
  /** In the language of the request, else in the default language, else the first one. */
  label: string;
  labels: Record<string, string>;
  /** Only an enum and a multi-enum field have them. */
  choices?: ICustomFieldChoiceView[];
  /** As they were defined, with all labels of the choices. */
  options: ICustomFieldOptions;
  required: boolean;
  default: unknown;
  filterable: boolean;
  sortable: boolean;
  searchable: boolean;
  position: number;
  /** The list column of the field, `meta.<key>`. */
  column: string;
  /** What a filter of a list can do with the column; empty unless the field is filterable. */
  operators: string[];
}

const label = { type: 'string', description: 'The label in the language of the request' };
const flag = { type: 'boolean' };

export const CustomFieldDefinitionViewSchema = {
  title: 'Custom field definition',
  type: 'object',
  required: ['key', 'type', 'label', 'labels', 'options', 'required', 'default', 'filterable', 'sortable', 'searchable', 'position', 'column', 'operators'],
  properties: {
    key: { type: 'string' },
    type: { type: 'string', enum: TYPE_NAMES },
    label,
    labels: LABELS_SCHEMA,
    choices: { type: 'array', items: { type: 'object', required: ['value', 'label'], properties: { value: { type: 'string' }, label } } },
    options: OPTIONS_SCHEMA,
    required: flag,
    default: { description: 'A value of the type, or null' },
    filterable: flag,
    sortable: flag,
    searchable: flag,
    position: { type: 'integer' },
    column: { type: 'string', description: 'The column of the field in a list, meta.<key>' },
    operators: { type: 'array', items: { type: 'string' }, description: 'The filter operators of the column; empty unless the field is filterable' },
  },
};

// The name that `@returns` of the controller gives.
DI.register(CustomFieldDefinitionViewSchema).asMapValue(SCHEMAS.key, 'ICustomFieldDefinitionView');

function labelOf(labels: Record<string, string>, languages: string[], fallback: string): string {
  const texts = [...languages.map((language) => labels[language]), ...Object.values(labels)];
  return texts.find((text) => text !== undefined && text.trim() !== '') ?? fallback;
}

/** @param languages - of the labels to answer, the best first */
export function viewOf(field: CustomFieldDefinition, languages: string[]): ICustomFieldDefinitionView {
  const choices = field.Options?.choices?.map(({ value, labels }) => ({ value, label: labelOf(labels, languages, value) }));
  return {
    key: field.Key,
    type: field.Type,
    label: labelOf(field.Labels, languages, field.Key),
    labels: field.Labels,
    ...(choices === undefined ? {} : { choices }),
    options: field.Options ?? {},
    required: field.Required,
    default: field.Default,
    filterable: field.Filterable,
    sortable: field.Sortable,
    searchable: field.Searchable,
    position: field.Position,
    column: columnOf(field),
    operators: field.Filterable ? [...FIELD_TYPES[field.Type].operators] : [],
  };
}
