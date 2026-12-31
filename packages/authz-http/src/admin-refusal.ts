import type { AuthzAdminFailure } from '@spinajs/authz';
import { BadRequestResponse, Conflict, ForbiddenResponse, NotFound, Ok, ServerError } from '@spinajs/http';
import type { Response } from '@spinajs/http';

const REFUSED = new Set(['forbidden', 'escalation', 'last_holder', 'self_lockout', 'protected_role']);

/** The HTTP status of an `AuthzAdminFailure` code: a refusal, also by an action hook, 403; a failing hook 500; `not_found` 404; `conflict` 409; the rest (validation) 400. */
export function adminErrorStatus(code: string): number {
  if (REFUSED.has(code) || code.startsWith('hook:')) return 403;
  if (code === 'hook_error') return 500;
  if (code === 'not_found') return 404;
  if (code === 'conflict') return 409;
  return 400;
}

/** `body` with `status`, one of 200, 403, 404, 409 and 500; any other status answers 400. */
export function respond(status: number, body: unknown): Response {
  switch (status) {
    case 200:
      return new Ok(body);
    case 403:
      return new ForbiddenResponse(body);
    case 404:
      return new NotFound(body);
    case 409:
      return new Conflict(body);
    case 500:
      return new ServerError(body);
    default:
      return new BadRequestResponse(body);
  }
}

/** The answer to a refused AuthzAdmin command: its status with `{ error: { code, message, field? } }`. */
export function refused(e: AuthzAdminFailure): Response {
  return respond(adminErrorStatus(e.code), { error: { code: e.code, message: e.message, ...(e.field === undefined ? {} : { field: e.field }) } });
}
