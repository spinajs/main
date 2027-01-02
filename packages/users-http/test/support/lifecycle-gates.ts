import sinon from 'sinon';

import type { AuthnContext } from '@spinajs/authn/contracts';
import { FreshAuthentication } from '@spinajs/authn-http';
import type { AuthnClientContext } from '@spinajs/authn-http';
import { AuthzCredentialAdminRule } from '@spinajs/users';

/** What a suite that calls `updateUser` directly passes as `@ClientContext()` and `@RequestContext()`: fresh auth is stubbed there. */
export const NO_CALLER: readonly [AuthnClientContext, AuthnContext] = [{}, { purpose: 'request', now: new Date() }];

/**
 * Lets the handler suites reach the account guard (AccountDisableHook): deactivate, ban and delete ask the credential admin rule first,
 * which needs a signed-in session these suites do not have; an update also asks fresh auth. Both gates are pinned over
 * http in `v3/lifecycle-guard.test.ts`; users' guard refuses the caller's own account there, so the self-lockout cases
 * of these suites describe the account guard behind an application rule that admits it. Undone by `sinon.restore()`.
 */
export function passLifecycleGates(): void {
  sinon.stub(FreshAuthentication.prototype, 'confirm').resolves();
  sinon.stub(AuthzCredentialAdminRule.prototype, 'allowed').resolves({ ok: true });
}
