import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';

import type { IdentityRef } from '../contracts/credentials.js';
import { IdentityStore } from '../contracts/identity.js';

/** Their strategies vouch for them through their own record checks: revocation, expiry, status of the owner. */
const VOUCHED_TYPES: ReadonlySet<string> = new Set(['service', 'agent']);

/** Whether the status of an identity lets it act: the one list of refusals for a login, a session and an impersonation. */
@PerChildInstance()
export class IdentityStatusCheck extends AsyncService {
  @Autoinject(IdentityStore, { check: true })
  protected Identities: IdentityStore;

  /**
   * The audit reason of a status that refuses `id`, or null. Only a vouched type skips the store, so an unknown type is
   * refused. `requireVerifiedAddress` also refuses an address the store reports as unverified.
   */
  public async refusal(id: IdentityRef, opts: { readonly requireVerifiedAddress?: boolean } = {}): Promise<string | null> {
    return VOUCHED_TYPES.has(id.type) ? null : this.ownerRefusal(id, opts);
  }

  /** As `refusal`, for the owner of a stored credential: a vouched type is asked about too, since this check is what vouches for it. */
  public async ownerRefusal(id: IdentityRef, opts: { readonly requireVerifiedAddress?: boolean } = {}): Promise<string | null> {
    const status = await this.Identities.status(id);
    if (!status.exists) return 'unknown_identity';
    if (status.deleted) return 'deleted';
    if (status.banned) return 'banned';
    if (!status.active) return 'inactive';
    // undefined: the store does not track it, so it cannot refuse.
    if (opts.requireVerifiedAddress === true && status.addressVerified === false) return 'unverified_address';
    return null;
  }
}
