import { userRef } from '@spinajs/users';
import { withProblemFields } from '@spinajs/http';
import { Forbidden, ResourceNotFound } from '@spinajs/exceptions';
import type { AuthnCredentialAdminService } from '@spinajs/authn';
import { hookRefusalOf } from '@spinajs/authn/hooks';
import type { CredentialAdminAction, Principal } from '@spinajs/authn/contracts';

type Refusal = 'forbidden' | 'protected_role' | 'escalation';

const REFUSALS: Record<Refusal, string> = {
  forbidden: 'you may not administer credentials of this user',
  protected_role: 'the user holds a protected role',
  escalation: 'the user holds rights you do not hold',
};

// @spinajs/http spreads an error's own enumerable props into the problem document, so `error` holds the code, as authn-http answers.
const coded = <E extends Error>(err: E, code: string): E => withProblemFields(err, { error: code });

/**
 * Runs `effect` as authn's `authn.admin.credentials` action for `actor` acting on user `uuid` (A25, SR-10), the action
 * authn-http's credential admin routes run: a CredentialAdminRule must admit it (users registers
 * AuthzCredentialAdminRule), and every before hook of the action must let it through. A rule's refusal answers
 * 403 with its code (`forbidden`, `protected_role`, `escalation`), or 404 `not_found`; a hook's 403
 * `{ error: 'action_refused', code }`, `hook_error` for a hook or a rule that failed. With no rule registered nobody can tell who
 * may administer whom, so every call is refused `forbidden`. A refusal of an action `effect` runs is rethrown.
 */
export async function withCredentialAdmin<T>(service: AuthnCredentialAdminService, actor: Principal, uuid: string, action: CredentialAdminAction, effect: () => Promise<T>): Promise<T> {
  try {
    return await service.run({ actor, target: userRef(uuid), action }, effect, () => ({}));
  } catch (err) {
    const refusal = hookRefusalOf(err, 'authn.admin.credentials');
    if (!refusal) {
      throw err;
    }
    if (refusal.code === 'not_found') {
      throw coded(new ResourceNotFound('No such user'), 'not_found');
    }
    if (Object.hasOwn(REFUSALS, refusal.code)) {
      throw coded(new Forbidden(REFUSALS[refusal.code as Refusal]), refusal.code);
    }
    throw withProblemFields(new Forbidden('the action was refused'), { error: 'action_refused', code: refusal.code });
  }
}
