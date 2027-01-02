import { Autoinject } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { AuthenticationStrategy, KeyRegistry } from '@spinajs/authn/contracts';
import type { AuthnContext, AuthnFailure, KeyAlgorithm, KeyRecord, StrategyOutcome, ThrottleKey } from '@spinajs/authn/contracts';
import { isValidField, kidField } from '@spinajs/authn/schemas';
import { KeySignatures } from '../jwk/key-signatures.js';
import { isUsableKey } from '../registry/registry.js';

/** Credentials longer than this are refused before any parsing (a header is parsed before its signature is checked). */
export const MAX_CREDENTIAL_LENGTH = 8192;

const STAMP_INTERVAL_MS = 60_000;

/** At most once a minute, so a busy client writes little; again when the clock went back. */
function stampDue(last: Date | undefined, now: Date): boolean {
  const since = last ? now.getTime() - last.getTime() : Infinity;
  return !(since >= 0 && since < STAMP_INTERVAL_MS);
}

/** What the key strategies share: the key lookup, the cost of an unusable key, the throttle keys and the outcomes. */
export abstract class KeyStrategy extends AuthenticationStrategy {
  @Autoinject(KeyRegistry)
  protected Registry: KeyRegistry;

  @Autoinject(KeySignatures)
  protected Signatures: KeySignatures;

  @Logger('authn-keys')
  protected Log: Log;

  /** Credentials name a kid before anything is verified; one that cannot be read throttles under one shared key. */
  protected throttleKeysOf(kid: string | null, ctx: AuthnContext): readonly ThrottleKey[] {
    const id = kid !== null && isValidField(kidField, kid) ? `key:${kid}` : 'key:?';
    return [
      { kind: 'account', value: id },
      { kind: 'account-ip', value: `${id}|${ctx.ip ?? ''}` },
    ];
  }

  /**
   * The key, when it is neither revoked nor expired at ctx.now. Otherwise the reason, for audit, and the algorithm of a
   * revoked or expired key, so the signature work costs what its real one would.
   */
  protected async usableKey(kid: string, ctx: AuthnContext): Promise<{ readonly key: KeyRecord } | { readonly key: null; readonly reason: AuthnFailure; readonly alg?: KeyAlgorithm }> {
    const key = isValidField(kidField, kid) ? await this.Registry.byId(kid) : null;
    if (!key) {
      return { key: null, reason: 'invalid_credentials' };
    }
    if (!isUsableKey(key, ctx.now)) {
      return { key: null, reason: key.revokedAt ? 'revoked' : 'expired', alg: key.alg };
    }
    return { key };
  }

  /** The signature work an unknown, revoked or expired key costs, so it answers in the time a known key does. */
  protected unknownKeyWork(alg: KeyAlgorithm, data: Uint8Array, signature: Uint8Array): void {
    this.Signatures.verifyNothing(alg, data, signature);
  }

  protected failure(reason: AuthnFailure): StrategyOutcome {
    return { ok: false, reason };
  }

  /** Stamps the key's last use when the registry can; a failed stamp costs the stamp, never the login. */
  protected async success(key: KeyRecord, method: string, ctx: AuthnContext): Promise<StrategyOutcome> {
    if (this.Registry.touch && stampDue(key.lastUsedAt, ctx.now)) {
      try {
        await this.Registry.touch(key.kid, ctx.now);
      } catch (err) {
        this.Log.error({ error: err, kid: key.kid }, 'Could not stamp the last use of key ${kid}');
      }
    }
    return { ok: true, identity: { type: key.owner.type, id: key.owner.id }, method, ...(key.scope ? { ceiling: key.scope } : {}) };
  }
}
