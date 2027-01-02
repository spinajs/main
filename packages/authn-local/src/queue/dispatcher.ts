import { AuthnMailDispatcher } from '../mail/contracts.js';
import type { AuthnMailRequest } from '../mail/contracts.js';
import { AuthnMailJob } from './job.js';

/** Emits an `AuthnMailJob` per request (`authn.local.mail.delivery: 'queue'`); a queue consumer delivers it. */
export class QueueAuthnMailDispatcher extends AuthnMailDispatcher {
  public async dispatch({ identity, purpose, ttlSeconds, requestedAt, lang }: AuthnMailRequest): Promise<void> {
    await AuthnMailJob.emit({ identityType: identity.type, identityId: identity.id, purpose, ttlSeconds, requestedAt: requestedAt.toISOString(), lang });
  }

  /** Nothing to wait for: `dispatch()` resolves once the queue has the job. */
  public async drain(): Promise<void> {}
}
