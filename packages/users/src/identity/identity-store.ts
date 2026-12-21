import { Autoinject, Injectable } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { IdentityStore } from '@spinajs/authn/contracts';
import type { IdentityRef, IdentityStatus } from '@spinajs/authn/contracts';

import { USER_COMMON_METADATA, User } from '../models/User.js';
import { userRef } from '../role-assignments.js';
import { runAsSystem } from '../system.js';
import { usersMatchingLogin } from './sql.js';

const UNKNOWN: IdentityStatus = Object.freeze({ exists: false, active: false, banned: false, deleted: false, invitePending: false, addressVerified: false });

/**
 * Users as authn identities (`user:<Uuid>`). Every lookup uses the base `User` and includes soft-deleted rows, so
 * `status` can answer `deleted`. Lookups run as SYSTEM: the caller is anonymous or UNATTENDED at login and reset, and an
 * application's user model may be an `@AccessResource`. No `provision`: JIT provisioning is off (design §22.5) and users does not offer it.
 */
@Injectable(IdentityStore)
export class UserIdentityStore extends IdentityStore {
  /** Never read: injecting it resolves the Orm, which binds the `User` model, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  /**
   * By email or login name, never by Id or Uuid. Case and the normalisation authn-local's throttle applies do not
   * matter, so the throttle and the lookup agree on the account. A value equal to the stored one as typed wins;
   * otherwise exactly one account must match, else null.
   */
  public async findByLogin(login: string): Promise<IdentityRef | null> {
    if (typeof login !== 'string' || login.trim() === '') {
      return null;
    }

    const typed = login.trim();
    const rows = await runAsSystem('identity-store', () => usersMatchingLogin(login));

    const ranked = rows.map((u) => ({ u, rank: u.Email === typed ? 0 : u.Login === typed ? 1 : 2 }));
    const best = Math.min(...ranked.map((r) => r.rank));
    const winners = ranked.filter((r) => r.rank === best);

    return winners.length === 1 ? userRef(winners[0].u.Uuid) : null;
  }

  public async status(id: IdentityRef): Promise<IdentityStatus> {
    const u = await this.find(id, true);
    if (!u) {
      return UNKNOWN;
    }

    return {
      exists: true,
      active: Boolean(u.IsActive),
      banned: u.IsBanned,
      deleted: Boolean(u.DeletedAt),
      invitePending: u.Metadata[USER_COMMON_METADATA.USER_INVITE_PENDING] === true,
      addressVerified: Boolean(u.EmailVerifiedAt),
    };
  }

  /**
   * The stored Email as is, so `findByLogin(display(id).email)` finds this identity again (an exact Email outranks any
   * other match): authn's inline re-authentication logs in with it. No email for an account without one, which then
   * cannot re-authenticate inline.
   */
  public async display(id: IdentityRef): Promise<{ email?: string; name?: string }> {
    const u = await this.find(id, false);
    if (!u) {
      return {};
    }
    return { ...(typeof u.Email === 'string' && u.Email.trim() !== '' ? { email: u.Email } : {}), name: u.Login };
  }

  protected async find(id: IdentityRef, withMetadata: boolean): Promise<User | undefined> {
    if (id?.type !== 'user' || typeof id.id !== 'string') {
      return undefined;
    }

    return runAsSystem('identity-store', async () => {
      const query = User.query().withDeleted().where('Uuid', id.id);
      return (await (withMetadata ? query.populate('Metadata') : query).first()) ?? undefined;
    });
  }
}
