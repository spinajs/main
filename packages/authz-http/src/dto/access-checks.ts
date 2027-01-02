import { PERMISSION_MAX_LENGTH, fieldNameField, fieldSchema, idField, typeField } from '@spinajs/authz';
import { Schema } from '@spinajs/validation';

/** ckit's default `maxChecks`. */
export const MAX_ACCESS_CHECKS = 100;

/** `POST /user/access/checks` body: only the list is validated, never its entries: a malformed entry, even a non-object, is answered false (see CLIENT_CHECK_SCHEMA). */
export const ACCESS_CHECKS_SCHEMA = fieldSchema('authz.http.accessChecks', { type: 'object', required: ['checks'], properties: { checks: { type: 'array', maxItems: MAX_ACCESS_CHECKS } } } as const);

/** One `checks[]` entry. Unknown keys are tolerated, as ckit's clients may send more; `subject` is compared with the caller, not validated. */
export const CLIENT_CHECK_SCHEMA = fieldSchema('authz.http.clientCheck', {
  type: 'object',
  required: ['object', 'permission'],
  properties: {
    object: { type: 'object', required: ['type', 'id'], properties: { type: typeField, id: idField } },
    permission: { type: 'string', minLength: 1, maxLength: PERMISSION_MAX_LENGTH },
    context: { type: 'object', properties: { field: fieldNameField, fieldMode: { enum: ['read', 'write'] } } },
  },
} as const);

/** The body of `POST /user/access/checks`. */
@Schema(ACCESS_CHECKS_SCHEMA)
export class AccessChecksDto {
  public checks: unknown[];

  constructor(data: Partial<AccessChecksDto>) {
    Object.assign(this, data);
  }
}
