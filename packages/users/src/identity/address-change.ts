import { DateTime } from 'luxon';
import { Autoinject, Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';
import { Orm, UniqueViolation } from '@spinajs/orm';
import { IdentityAddressChange } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { hookRefusalOf } from '@spinajs/authn/hooks';

import { assertUserUnique, updateUser } from '../actions.js';
import { UserAlreadyExists } from '../exceptions.js';
import type { User } from '../models/User.js';
import { runAsSystem } from '../system.js';
import { pendingEmailOf, storePendingEmail, userWithMetadata } from './pending-email.js';

/**
 * The address an account asked to move to (`requestEmailChange()`), kept in the reserved metadata key `user:email:pending`.
 * Read and applied as SYSTEM: the link is redeemed anonymously.
 */
@Injectable(IdentityAddressChange)
export class UserAddressChange extends IdentityAddressChange {
  /** Never read: injecting it resolves the Orm, which binds the `User` model, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  @Logger('users')
  protected Log: Log;

  public async pending(id: IdentityRef): Promise<string | null> {
    return pendingEmailOf(await this.user(id));
  }

  public async confirm(id: IdentityRef, address: string, at: Date): Promise<boolean> {
    const u = await this.user(id);
    if (!u || pendingEmailOf(u) !== address) return false;

    try {
      await runAsSystem('address-change', async () => {
        // updateUser() checks only what a hook changed, and the unique index does not fold letter case everywhere.
        await assertUserUnique(undefined, address, u.Id);
        await updateUser(u, { Email: address, EmailVerifiedAt: DateTime.fromJSDate(at) });
      });
      return true;
    } catch (err) {
      if (!(err instanceof UserAlreadyExists || err instanceof UniqueViolation || hookRefusalOf(err, 'users.update'))) throw err;
      this.Log.warn({ userUuid: u.Uuid, errorClass: (err as Error).name }, 'The confirmed email change of user ${userUuid} was refused: ${errorClass}');
      await storePendingEmail(u, null);
      return false;
    }
  }

  private async user(id: IdentityRef): Promise<User | undefined> {
    return id?.type === 'user' && typeof id.id === 'string' ? userWithMetadata(id.id) : undefined;
  }
}
