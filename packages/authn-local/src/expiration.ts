import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import './register-schema.js';
import { errorClassOf } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { PasswordCredentialStore, PasswordService } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';

import { EXPIRED_PASSWORD_MARKER } from './hasher.js';

const DAY_MS = 86_400_000;

/** Knows when each password was set; @spinajs/users implements it. */
export abstract class PasswordAgeSource {
  public abstract passwordsSetBefore(cutoff: Date): Promise<readonly IdentityRef[]>;
}

export interface PasswordExpirationResult {
  /** Set when the job did nothing: it is disabled, or no `PasswordAgeSource` is registered. */
  readonly idle?: 'disabled' | 'no_source';
  readonly expired: number;
  /** Already holding the expiry marker, or no password at all. */
  readonly skipped: number;
  readonly failed: number;
}

/**
 * Expires every password set more than `maxAgeDays` ago (D16, A30) with cause `aged`. Runs only when called (the
 * `authn:password-expire` command); apps schedule it.
 */
@Injectable()
export class PasswordExpirationJob {
  @Config('authn.local.expiration.enabled')
  protected Enabled: boolean;

  @Config('authn.local.expiration.maxAgeDays')
  protected MaxAgeDays: number;

  @Logger('authn-local')
  protected Log: Log;

  @Autoinject(PasswordAgeSource, { optional: true })
  protected Ages: PasswordAgeSource | undefined;

  @Autoinject(PasswordCredentialStore)
  protected Passwords: PasswordCredentialStore;

  @Autoinject(PasswordService)
  protected Service: PasswordService;

  public async run(now: Date = new Date()): Promise<PasswordExpirationResult> {
    if (!this.Enabled) {
      return { idle: 'disabled', expired: 0, skipped: 0, failed: 0 };
    }
    if (!this.Ages) {
      this.Log.warn('No PasswordAgeSource is registered: no password was expired');
      return { idle: 'no_source', expired: 0, skipped: 0, failed: 0 };
    }

    const counts = { expired: 0, skipped: 0, failed: 0 };
    for (const id of await this.Ages.passwordsSetBefore(new Date(now.getTime() - this.MaxAgeDays * DAY_MS))) {
      try {
        const stored = await this.Passwords.get(id);
        // null: no password to expire (an OIDC-only or service identity listed by mistake); it must get no reset mail.
        if (stored === null || stored === EXPIRED_PASSWORD_MARKER) {
          counts.skipped++;
          continue;
        }
        await this.Service.expire(id, { cause: 'aged' }, { now, purpose: 'request' });
        counts.expired++;
      } catch (err) {
        counts.failed++;
        // The name only: a store error may carry the hash in its message.
        this.Log.warn({ identityType: id.type, identityId: id.id, errorName: errorClassOf(err) }, 'Could not expire the password of ${identityType} ${identityId}: ${errorName}');
      }
    }
    return counts;
  }
}
