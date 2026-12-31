import { AuthzAdminFailure } from '@spinajs/authz';
import type { AuthzAdminError, Principal } from '@spinajs/authz';
import { adminErrorStatus } from '@spinajs/authz-http';
import { Forbidden, InvalidArgument, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import { withProblemFields } from '@spinajs/http';

const HOOK_CODE = 'hook:';

/**
 * The caller as the actor of AuthzAdmin commands and account guard checks: an authenticated user principal. Anything
 * else (none, unauthenticated, SYSTEM, a service, an agent acting for a user) is refused; the routes never act as SYSTEM,
 * which AuthzAdmin's guard does not check.
 */
export function userActor(principal: Principal | null | undefined): Principal {
  if (!principal || principal.authenticated !== true || principal.type !== 'user' || typeof principal.id !== 'string' || principal.id === '') {
    throw new Forbidden('this route acts for a signed-in user');
  }

  return principal;
}

/**
 * The exception http answers with the status `adminErrorStatus` gives the code, an action hook's refusal with the fields of
 * `asActionRefusal`; undefined for `hook_error`, a server error that stays the failure it is.
 */
export function refusalOf(error: AuthzAdminError, field = 'Role'): Error | undefined {
  const cause = new AuthzAdminFailure(error.code, error.message, error.field);

  switch (adminErrorStatus(error.code)) {
    case 400:
      return new InvalidArgument(`Role refused: ${error.message}`, field, error.code, cause);
    case 403: {
      const refused = new Forbidden(error.message, cause);
      return error.code.startsWith(HOOK_CODE) ? withProblemFields(refused, { error: 'action_refused', code: error.code.slice(HOOK_CODE.length) }) : refused;
    }
    case 404:
      return new ResourceNotFound(error.message, cause);
    case 409:
      return new ResourceDuplicated(error.message, cause);
    default:
      return undefined;
  }
}

/** Runs `work`, turning a thrown AuthzAdmin refusal into its HTTP exception; anything else is rethrown. */
export async function asHttpRefusal<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof AuthzAdminFailure) {
      throw refusalOf(err, err.field) ?? err;
    }
    throw err;
  }
}
