import { InvalidArgument } from '@spinajs/exceptions';

import { PASSWORD_HARD_CAP } from '../contracts/password.js';

/**
 * Field schemas shared by the authn packages: DTOs embed them under `properties`, services that are called without a
 * route check their arguments against the same `maxLength`. The fragments carry no `$id`, because ajv refuses one `$id`
 * twice in a schema (`password` and `confirmPassword`); `bodyOf` and `fieldSchema` add an `authn.` id, which the
 * validation package checks without coercion.
 */

const ID_PREFIX = 'authn.';

const bounded = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength }) as const;

export const loginField = bounded(PASSWORD_HARD_CAP);
export const passwordField = bounded(PASSWORD_HARD_CAP);
export const secretField = passwordField;
export const codeField = passwordField;
/** A presented access token (`authn.token`), before it is hashed. */
export const tokenSecretField = passwordField;
/** A token's uuid. */
export const tokenIdField = bounded(64);
export const sessionHandleField = bounded(128);
export const mfaStepField = bounded(64);
/** Fits a WebAuthn assertion as JSON text. */
export const mfaResponseField = bounded(65536);
/** `authn_identity` column width. */
export const oidcSubjectField = bounded(255);
export const oidcGroupField = { type: 'string', maxLength: 255 } as const;
export const oidcGroupsField = { type: 'array', maxItems: 256, items: oidcGroupField } as const;
export const kidField = { type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' } as const;
export const isoInstantField = { type: 'string', format: 'date-time', maxLength: 40 } as const;
export const identityRefField = {
  oneOf: [bounded(256), { type: 'object', additionalProperties: false, required: ['type', 'id'], properties: { type: bounded(64), id: bounded(256) } }],
} as const;

function checkedId(id: string): string {
  if (typeof id !== 'string' || !id.startsWith(ID_PREFIX) || id.length === ID_PREFIX.length) {
    throw new InvalidArgument(`authn schema id ${JSON.stringify(id)} must start with '${ID_PREFIX}'`);
  }
  return id;
}

/** A closed object schema (unknown keys are refused) with an `authn.` `$id`. */
export function bodyOf(required: readonly string[], properties: Record<string, object>, id: string): object {
  return { $id: checkedId(id), type: 'object', additionalProperties: false, required: [...required], properties: { ...properties } };
}

/** `field` as a schema of its own, with an `authn.` `$id`. */
export function fieldSchema<T extends object>(id: string, field: T): T & { readonly $id: string } {
  return { $id: checkedId(id), ...field };
}
