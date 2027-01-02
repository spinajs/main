import { CUSTOM_FIELDS_PROPERTY } from '@spinajs/custom-fields';
import type { CustomFieldDefinition } from '@spinajs/custom-fields';

/** The name of a field as a column of a list, `meta.<key>`. */
export function columnOf(field: CustomFieldDefinition): string {
  return `${CUSTOM_FIELDS_PROPERTY}.${field.Key}`;
}
