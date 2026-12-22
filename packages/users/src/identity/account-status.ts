import { principalKey } from '@spinajs/authz';
import type { PrincipalRef } from '@spinajs/authz';
import { EXPIRED_PASSWORD_MARKER } from '@spinajs/authn-local';
import { AccountStatusSource } from '@spinajs/authz-rbac';
import { Injectable } from '@spinajs/di';
import { chunk } from '@spinajs/util';

import { USER_COMMON_METADATA, User } from '../models/User.js';
import { userRef } from '../role-assignments.js';

const LOOKUP_CHUNK = 100;

/**
 * Tells AuthzAdmin's last-holder check which users are in service: the row exists and is not soft-deleted, the
 * account is active, not banned (a timed ban counts until it ends) and has no pending invite, and its password does
 * not hold authn-local's expiry marker. Both an admin expiry and the `authn.local.expiration` job write that marker;
 * a password past `maxAgeDays` still logs in until the job marks it, so its age alone does not count. Any other
 * principal type, and a Uuid with no row, is not in service.
 */
@Injectable(AccountStatusSource)
export class UserAccountStatusSource extends AccountStatusSource {
  public async inService(refs: readonly PrincipalRef[]): Promise<ReadonlyMap<string, boolean>> {
    const answers = new Map<string, boolean>();
    const uuids = new Set<string>();
    for (const ref of refs) {
      answers.set(principalKey(ref), false);
      if (ref.type === 'user' && typeof ref.id === 'string') uuids.add(ref.id);
    }

    const ids = [...uuids];
    // spinajs-orm-ignore ORM102: deliberate batching, one query per LOOKUP_CHUNK uuids
    for (const part of chunk(ids, LOOKUP_CHUNK)) {
      // The ban and the invite marker live in the metadata; a row read without it would pass as in service.
      const rows = (await User.query()
        .withDeleted()
        .whereIn('Uuid', part)
        .populate('Metadata')) as User[];
      for (const u of rows) {
        answers.set(principalKey(userRef(u.Uuid)), inService(u));
      }
    }

    return answers;
  }
}

function inService(u: User): boolean {
  return u.canAct() && u.Metadata[USER_COMMON_METADATA.USER_INVITE_PENDING] !== true && u.Password !== EXPIRED_PASSWORD_MARKER;
}
