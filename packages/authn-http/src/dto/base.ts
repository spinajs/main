import { isoInstantField, passwordField } from '@spinajs/authn/schemas';
import { isPlainObject } from '@spinajs/util';

/**
 * A body DTO: the fields of a JSON object body, which its `@Schema` then checks; anything else gives no fields. A value built
 * from the fields is a method, not a getter: a body with a field of that name would throw in the constructor.
 */
export abstract class AuthnInput {
  constructor(data?: unknown) {
    if (isPlainObject(data)) Object.assign(this, data);
  }
}

/**
 * The password a FreshAuth route, the role switch or impersonation re-authenticates with. No maxLength:
 * reauthCredentials refuses a longer one as a failed re-authentication and audits it (`password_too_long`). An empty
 * one counts as none.
 */
export const inlinePasswordField = { type: 'string', description: 'the account password, when the session is not fresh' } as const;

/** The optional confirmation next to a `password`. */
export const confirmPasswordField = { ...passwordField, const: { $data: '1/password' } } as const;

/**
 * An instant `new Date()` reads as it is written. The format alone also lets through a lower-case `t` or `z`, a space for
 * the `T`, a leap second, a zone without minutes and one of 24 hours or more.
 */
export const instantField = { ...isoInstantField, pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:[0-5]\\d(\\.\\d{1,9})?(Z|[+-]([01]\\d|2[0-3]):[0-5]\\d)$' } as const;

/** No C0 or C1 control character and no DEL. */
export const NO_CONTROL_CHARACTERS = '^[^\\u0000-\\u001f\\u007f-\\u009f]*$';

/** A non-empty string of at most `maxLength` characters. */
export const bounded = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength }) as const;
