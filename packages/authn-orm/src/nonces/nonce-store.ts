import { NonceStore } from '@spinajs/authn/contracts';
import { Autoinject, Injectable, PerChildInstance } from '@spinajs/di';
import { Orm, UniqueViolation, everyNthCall } from '@spinajs/orm';

import { AuthnNonce } from '../models/AuthnNonce.js';
import { checkedMs, checkedText, instant } from '../support/sql.js';

const KEY_MAX = 160;
const PURGE_EVERY = 64;
const PURGE_BATCH = 500;
/** A miss after a duplicate means a purge removed the row in between; a few retries cover that. */
const MAX_TRIES = 8;

/** `authn_nonce`: the primary key makes a claim atomic across processes; an expired row is taken over with a conditional update. */
@PerChildInstance()
@Injectable(NonceStore)
export class DbNonceStore extends NonceStore {
  /** Never read: injecting it resolves the Orm, which binds the models, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  private readonly purgeDue = everyNthCall(PURGE_EVERY);

  public async claim(key: string, expiresAt: Date, now: Date): Promise<boolean> {
    checkedText(key, KEY_MAX, 'DbNonceStore.claim: key');
    const expires = instant(checkedMs(expiresAt, 'DbNonceStore.claim: expiresAt'));
    const t = instant(checkedMs(now, 'DbNonceStore.claim: now'));
    if (this.purgeDue()) {
      await this.purge(now);
    }

    // spinajs-orm-ignore ORM102: bounded retry of the insert/update race, at most MAX_TRIES passes
    for (let i = 0; i < MAX_TRIES; i++) {
      try {
        await AuthnNonce.insert({ k: key, expires_at: expires });
        return true;
      } catch (err) {
        if (!(err instanceof UniqueViolation)) throw err;
      }
      if ((await AuthnNonce.update({ expires_at: expires }).where('k', key).where('expires_at', '<=', t)).RowsAffected === 1) {
        return true;
      }
      const live = await AuthnNonce.query().columns(['k']).where('k', key).where('expires_at', '>', t);
      if (live.length > 0) return false;
    }
    return false;
  }

  /** Deletes up to one batch of expired keys; returns how many went. */
  public async purge(now: Date = new Date()): Promise<number> {
    const t = instant(checkedMs(now, 'DbNonceStore.purge: now'));
    // MSSQL pages with OFFSET … FETCH, which needs an ORDER BY.
    const keys = (await AuthnNonce.query().columns(['k']).where('expires_at', '<=', t).orderBy('k').take(PURGE_BATCH)).map((r) => r.k);
    if (keys.length === 0) return 0;
    return (await AuthnNonce.destroy().whereIn('k', keys).where('expires_at', '<=', t)).RowsAffected;
  }
}
