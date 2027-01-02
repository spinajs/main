import { SyncService } from '@spinajs/di';
import type { IdentityRef } from '@spinajs/authn/contracts';

export type AuthnMailPurpose = 'reset' | 'invite' | 'verify' | 'code' | 'account-exists' | 'email-change';

/** Holds no secret: the secret or code is issued when the mail is delivered (SR-09). */
export interface AuthnMailRequest {
  readonly identity: IdentityRef;
  readonly purpose: AuthnMailPurpose;
  readonly ttlSeconds: number;
  readonly requestedAt: Date;
  readonly lang?: string;
}

/**
 * Hands an authn mail request on for delivery after the caller has its answer. `authn.local.mail.delivery` names the
 * implementation: `InlineAuthnMailDispatcher`, `QueueAuthnMailDispatcher` (`@spinajs/authn-local/queue`) or your own.
 */
export abstract class AuthnMailDispatcher extends SyncService {
  public abstract dispatch(request: AuthnMailRequest): Promise<void>;

  /** Resolves when everything dispatched so far has been delivered (inline) or handed to the queue (queue). Tests and shutdown. */
  public abstract drain(): Promise<void>;
}
