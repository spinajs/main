import { MfaSecretStore } from '@spinajs/authn/contracts';
import type { IdentityRef, MfaRecord } from '@spinajs/authn/contracts';
import { Autoinject, DI, Injectable, PerChildInstance } from '@spinajs/di';
import { UnexpectedServerError } from '@spinajs/exceptions';
import { Orm, UniqueViolation } from '@spinajs/orm';
import { _between, _check_arg, _integer, _is_number } from '@spinajs/util';
import { sha256 } from '@spinajs/util/crypto';
import type { IWhereBuilder } from '@spinajs/orm';
import type { DateTime } from 'luxon';

import { identityKey } from '../identity.js';
import { AuthnMfa } from '../models/AuthnMfa.js';
import { checkedMs, checkedText, dateOf, instant } from '../support/sql.js';
import { columnValues } from '../support/values.js';

/** Each retry means a parallel `remove` deleted the row between this call's insert and update. */
const MAX_TRIES = 8;

const stepName = (step: string): string => checkedText(step, 32, 'DbMfaStore: step');

function lastStepOf(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(String(value));
  if (!Number.isSafeInteger(n)) throw new UnexpectedServerError(`DbMfaStore: last_step ${String(value)} is not a safe integer`);
  return n;
}

const confirmed = (r: Pick<AuthnMfa, 'confirmed_at'>): boolean => r.confirmed_at !== null && r.confirmed_at !== undefined;

/** The columns `put` writes: unconfirmed, no accepted time step. */
function pending(secretEnc: string, keyId: string, createdAt: DateTime): Partial<AuthnMfa> {
  return columnValues<AuthnMfa>({ secret_enc: secretEnc, secret_hash: sha256(secretEnc), key_id: keyId, confirmed_at: null, last_step: null, created_at: createdAt });
}

/**
 * `authn_mfa` for MFA steps. Rows are keyed by `identityKey(id)` and the step name. The store keeps cipher text and its
 * key id only. Replay is decided in SQL.
 */
@PerChildInstance()
@Injectable()
export class DbMfaStore extends MfaSecretStore {
  /** Never read: injecting it resolves the Orm, which binds the models, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  public async get(id: IdentityRef, step: string): Promise<MfaRecord | null> {
    const identity = identityKey(id);
    const name = stepName(step);
    const rows = await AuthnMfa.query().columns(['identity', 'step', 'secret_enc', 'key_id', 'last_step', 'confirmed_at', 'created_at']).where('identity', identity).where('step', name);
    const r = rows.find((x) => x.identity === identity && x.step === name);
    if (!r) return null;
    return Object.freeze({
      secretEnc: r.secret_enc,
      keyId: r.key_id,
      confirmedAt: r.confirmed_at ? dateOf(r.confirmed_at) : null,
      lastStep: lastStepOf(r.last_step),
      createdAt: dateOf(r.created_at),
    });
  }

  /**
   * Stores the step unconfirmed, with no accepted time step and created now, replacing a pending one. A confirmed
   * step is never overwritten: false means a confirmed row exists and nothing changed. The
   * replacing update is conditional on `confirmed_at IS NULL`, so a confirmation that lands first always wins.
   */
  public async put(id: IdentityRef, step: string, secretEnc: string, keyId: string): Promise<boolean> {
    const identity = identityKey(id);
    const name = stepName(step);
    checkedText(secretEnc, Number.MAX_SAFE_INTEGER, 'DbMfaStore: secretEnc');
    checkedText(keyId, 32, 'DbMfaStore: keyId');
    const ms = checkedMs(new Date(), 'DbMfaStore.put: the clock');

    const fields = pending(secretEnc, keyId, instant(ms));
    for (let i = 0; i < MAX_TRIES; i++) {
      try {
        await AuthnMfa.insert({ identity, step: name, ...fields });
        return true;
      } catch (err) {
        if (!(err instanceof UniqueViolation)) throw err;
      }
      if ((await AuthnMfa.update(fields).where('identity', identity).where('step', name).whereNull('confirmed_at')).RowsAffected === 1) return true;
      // No row updated: either it is confirmed, or a parallel remove deleted it and the insert is worth retrying.
      if ((await this.get(id, name))?.confirmedAt) return false;
    }
    throw new UnexpectedServerError(`DbMfaStore.put: the ${name} row kept changing under this call`);
  }

  /** One update on the hash of the cipher text: the `text` column itself does not compare exactly on every engine. */
  public async confirm(id: IdentityRef, step: string, expectedSecretEnc: string): Promise<boolean> {
    const identity = identityKey(id);
    const name = stepName(step);
    checkedText(expectedSecretEnc, Number.MAX_SAFE_INTEGER, 'DbMfaStore: expectedSecretEnc');
    const ms = checkedMs(new Date(), 'DbMfaStore.confirm: the clock');
    const r = await AuthnMfa.update({ confirmed_at: instant(ms) })
      .where('identity', identity)
      .where('step', name)
      .whereNull('confirmed_at')
      .where('secret_hash', sha256(expectedSecretEnc));
    return r.RowsAffected === 1;
  }

  /** True once per time step, and never for a step at or below the last accepted one; false when the step does not exist. */
  public async acceptStep(id: IdentityRef, step: string, timeStep: number): Promise<boolean> {
    const identity = identityKey(id);
    const name = stepName(step);
    _check_arg(_is_number(_integer(), _between(0, Number.MAX_SAFE_INTEGER)))(timeStep, 'timeStep');
    const older = function (this: IWhereBuilder<unknown>) {
      this.whereNull('last_step');
      this.orWhere('last_step', '<', timeStep);
    };
    return (await AuthnMfa.update({ last_step: timeStep }).where('identity', identity).where('step', name).where(older)).RowsAffected === 1;
  }

  public async remove(id: IdentityRef, step: string): Promise<void> {
    const identity = identityKey(id);
    const name = stepName(step);
    await AuthnMfa.destroy().where('identity', identity).where('step', name);
  }

  /** The names of the identity's confirmed steps. */
  public async confirmedSteps(id: IdentityRef): Promise<string[]> {
    const identity = identityKey(id);
    const rows = await AuthnMfa.query().columns(['identity', 'step', 'confirmed_at']).where('identity', identity).whereNotNull('confirmed_at');
    return rows.filter((r) => r.identity === identity && confirmed(r)).map((r) => r.step);
  }

  /**
   * Each step name with a confirmed row of any identity, once. Deduplicated here, not with DISTINCT, which folds
   * `totp` and `TOTP` into one under a case-blind collation (MySQL's default); one row per confirmed enrolment.
   */
  public async confirmedStepNames(): Promise<string[]> {
    const rows = await AuthnMfa.query().columns(['step', 'confirmed_at']).whereNotNull('confirmed_at');
    return [...new Set(rows.filter(confirmed).map((r) => r.step))];
  }
}

// A store that the application registered before this import stays in use.
if (!DI.hasImplementation(MfaSecretStore)) {
  DI.register(DbMfaStore).as(MfaSecretStore);
}
