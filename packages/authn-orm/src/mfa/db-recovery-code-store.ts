import { randomUUID } from 'node:crypto';

import { RecoveryCodeStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Autoinject, DI, Injectable, PerChildInstance } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

import { identityKey } from '../identity.js';
import { AuthnRecoveryCode } from '../models/AuthnRecoveryCode.js';
import { checkedMs, instant } from '../support/sql.js';
import { columnValues } from '../support/values.js';

/** `RecoveryCodeStore` on `authn_recovery_code`. Two parallel `issue` calls for one identity may leave both sets. */
@PerChildInstance()
@Injectable()
export class DbRecoveryCodeStore extends RecoveryCodeStore {
  /** Never read: injecting it resolves the Orm, which binds the models, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  public async remove(id: IdentityRef): Promise<void> {
    await AuthnRecoveryCode.destroy().where('identity', identityKey(id));
  }

  protected async replace(id: IdentityRef, hashes: readonly string[]): Promise<void> {
    const identity = identityKey(id);
    await AuthnRecoveryCode.transaction(async () => {
      await AuthnRecoveryCode.destroy().where('identity', identity);
      if (hashes.length > 0) await AuthnRecoveryCode.insert(hashes.map((code_hash) => columnValues<AuthnRecoveryCode>({ id: randomUUID(), identity, code_hash, used_at: null })));
    });
  }

  protected async spend(id: IdentityRef, hash: string): Promise<boolean> {
    const ms = checkedMs(new Date(), 'DbRecoveryCodeStore: the clock');
    const r = await AuthnRecoveryCode.update({ used_at: instant(ms) })
      .where('identity', identityKey(id))
      .where('code_hash', hash)
      .whereNull('used_at');
    return r.RowsAffected > 0;
  }
}

// A store that the application registered before this import stays: the codes of its users are in that store.
if (!DI.hasImplementation(RecoveryCodeStore)) {
  DI.register(DbRecoveryCodeStore).as(RecoveryCodeStore);
}
