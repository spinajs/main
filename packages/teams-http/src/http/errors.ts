import { AuthzAdminFailure } from '@spinajs/authz';
import { adminErrorStatus, respond } from '@spinajs/authz-http';
import { InvalidArgument, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import type { Response } from '@spinajs/http';
import { InvitationRefused } from '@spinajs/teams';

export interface TeamsHttpError {
  readonly code: string;
  readonly message: string;
  readonly field?: string;
}

const INVITATION_REFUSED = new Set(['invitation_email_mismatch', 'invitation_not_a_user', 'invitation_inviter_lost_authority']);
const INVITATION_SPENT = new Set(['invitation_expired', 'invitation_revoked', 'invitation_used_up']);

/** The status of an invitation code: 403 for a refusal, 404 for an unknown token, 409 for a spent one. An AuthzAdmin code answers as `adminErrorStatus` says. */
export function teamsErrorStatus(code: string): number {
  if (INVITATION_REFUSED.has(code)) return 403;
  if (INVITATION_SPENT.has(code)) return 409;
  if (code === 'invitation_unknown') return 404;
  return adminErrorStatus(code);
}

function answer(status: number, code: string, message: string, field?: string): { readonly status: number; readonly error: TeamsHttpError } {
  return Object.freeze({ status, error: Object.freeze({ code, message, ...(field === undefined || field === null ? {} : { field }) }) });
}

/**
 * The answer to an error a teams service throws. Undefined for what http and authz-http answer
 * themselves (AccessDenied 403, ValidationFailed 400) and for anything else, which stays a 500:
 * a driver error carries a `code` too and must not be read as a refusal.
 */
export function teamsFailureAnswer(e: unknown): { readonly status: number; readonly error: TeamsHttpError } | undefined {
  if (e instanceof AuthzAdminFailure) return answer(teamsErrorStatus(e.code), e.code, e.message, e.field);
  // InvitationRefused is a Forbidden for every code; a client needs 404 for an unknown token and 409 for a spent one.
  if (e instanceof InvitationRefused) {
    const code = `invitation_${e.code}`;
    return answer(teamsErrorStatus(code), code, e.message);
  }
  if (e instanceof ResourceNotFound) return answer(404, 'not_found', e.message);
  if (e instanceof ResourceDuplicated) return answer(409, 'conflict', e.message);
  if (e instanceof InvalidArgument) return answer(400, 'invalid_request', e.message, e.fieldName);
  return undefined;
}

/**
 * The `@OnError` handler of the team routes: a service error with a known answer becomes `{ error: { code, message, field? } }`
 * with its status. For the stage `action` only: an InvalidArgument of an earlier stage keeps http's own answer.
 */
export function teamsErrorResponse(err: Error): Response | undefined {
  const known = teamsFailureAnswer(err);
  return known && respond(known.status, { error: known.error });
}
