import type { BadRequest, Forbidden, ResourceNotFound } from '@spinajs/exceptions';

import { malformed, notFound, refused } from '../policies/v3/errors.js';

// Answers of the credential admin routes; dto/credential-admin.ts checks the `:uuid` and the bodies. No answer carries a
// secret: a reset secret travels in the owner's mail only, and an MFA reset hands out nothing (A25, SR-10).

export const invalidSendReset = (): BadRequest => malformed('invalid_send_reset', 'sendReset must be true or false');

/** One answer for an id that cannot be a user and for one the guard does not know. */
export const targetNotFound = (): ResourceNotFound => notFound('not_found', 'No such user');

export type GuardRefusal = 'forbidden' | 'protected_role' | 'escalation' | 'not_found';

const REFUSALS: Record<Exclude<GuardRefusal, 'not_found'>, string> = {
  forbidden: 'you may not administer credentials of this user',
  protected_role: 'the user holds a protected role',
  escalation: 'the user holds rights you do not hold',
};

/** 403 with the guard's code, or 404 `not_found`; a code the routes do not know is 403 `forbidden`. */
export function guardRefusal(code: unknown): Forbidden | ResourceNotFound {
  if (code === 'not_found') return targetNotFound();
  const known = typeof code === 'string' && Object.hasOwn(REFUSALS, code) ? (code as keyof typeof REFUSALS) : 'forbidden';
  return refused(known, REFUSALS[known]);
}
