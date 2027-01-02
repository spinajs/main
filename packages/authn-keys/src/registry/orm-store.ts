import { Autoinject, Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { Orm, UniqueViolation, modelDriver, rowsAffected } from '@spinajs/orm';
import type { ISelectQueryBuilder } from '@spinajs/orm';
import type { Ceiling, IdentityRef, KeyOwner, KeyRecord } from '@spinajs/authn/contracts';
import { parsePrincipalKey, principalKey, sameRef } from '@spinajs/authn/contracts';
import { AuthnKey } from '../models/AuthnKey.js';
import { isPlainObject } from '@spinajs/util';
import { DateTime } from 'luxon';
import { ceilingOf } from './ceiling.js';
import { KeyStore } from './store.js';

/** The converters read some stored values as null, as they read NULL: a datetime they cannot parse (text, a MySQL zero date, an infinity) and the JSON text `null`. The flags tell the two apart. */
function withValueFlags(query: ISelectQueryBuilder<AuthnKey[]>): ISelectQueryBuilder<AuthnKey[]> {
  return query
    .select('*')
    .selectCondition('expires_at_set', function () {
      this.whereNotNull('expires_at');
    })
    .selectCondition('revoked_at_set', function () {
      this.whereNotNull('revoked_at');
    })
    .selectCondition('scope_set', function () {
      this.whereNotNull('scope');
    });
}

/** The limits stored with a key: undefined when the row has none, null when the store cannot read them. */
function scopeOf(row: AuthnKey): Ceiling | null | undefined {
  return row.scope == null && !row.scope_set ? undefined : (ceilingOf(row.scope) ?? null);
}

/** The columns whose stored value the store cannot read; one of them makes the key unusable. */
function unreadableColumns(row: AuthnKey, scope: Ceiling | null | undefined): string[] {
  const unreadable = {
    jwk: !isPlainObject(row.jwk),
    scope: scope === null,
    expires_at: row.expires_at_set === true && !row.expires_at,
    revoked_at: row.revoked_at_set === true && !row.revoked_at,
    // NOT NULL, so a null here is a stored value the converter could not read.
    created_at: !row.created_at,
  };
  return Object.entries(unreadable).flatMap(([column, is]) => (is ? [column] : []));
}

/** authn_key through the ORM (connection 'default', migration AuthnKeys_2026_10_02_00_00_00). */
@Injectable(KeyStore)
export class OrmKeyStore extends KeyStore {
  /** The cli resolves only the command it runs, so without this the models are unbound and every query throws. */
  @Autoinject(Orm)
  protected Orm: Orm;

  @Logger('authn-keys')
  protected Log: Log;

  async insert(key: KeyRecord): Promise<'inserted' | 'duplicate'> {
    const row = new AuthnKey({
      kid: key.kid,
      owner_type: key.owner.type,
      owner_id: key.owner.id,
      alg: key.alg,
      jwk: key.jwk,
      thumbprint: key.thumbprint,
      scope: key.scope ?? null,
      name: key.name ?? null,
      created_by: key.createdBy ? principalKey(key.createdBy) : null,
      created_at: DateTime.fromJSDate(key.createdAt),
      ...(key.expiresAt ? { expires_at: DateTime.fromJSDate(key.expiresAt) } : {}),
    });
    try {
      await row.insert();
    } catch (e) {
      if (e instanceof UniqueViolation) {
        return 'duplicate';
      }
      throw e;
    }
    return 'inserted';
  }

  async get(kid: string): Promise<KeyRecord | null> {
    // A case-insensitive collation (MySQL's default) would also match another case of the kid.
    const row = (await withValueFlags(AuthnKey.query().where('kid', kid))).find((r) => r.kid === kid);
    return row ? this.recordOf(row) : null;
  }

  async listByOwner(owner: IdentityRef): Promise<readonly KeyRecord[]> {
    const rows = await withValueFlags(AuthnKey.query().where({ owner_type: owner.type, owner_id: owner.id }));
    return rows.map((r) => this.recordOf(r));
  }

  private recordOf(row: AuthnKey): KeyRecord {
    const scope = scopeOf(row);
    const unreadable = unreadableColumns(row, scope);
    if (unreadable.length > 0) {
      // The kid is a public key id; the warning never carries the key material.
      this.Log.warn({ kid: row.kid, columns: unreadable.join(', ') }, 'authn_key ${kid} is not usable: the store cannot read its ${columns}');
    }
    /** An invalid Date, which isUsableKey reads as revoked and as expired, for a column the store cannot read. */
    const instantOf = (value: DateTime | undefined, ...columns: string[]): Date | undefined => (columns.some((c) => unreadable.includes(c)) ? new Date(NaN) : value?.toJSDate());
    const createdBy = row.created_by ? parsePrincipalKey(row.created_by) : undefined;
    // A key without the limits it was stored with must not work, so an unreadable scope ends it.
    const expiresAt = instantOf(row.expires_at, 'expires_at', 'scope', 'jwk');
    const revokedAt = instantOf(row.revoked_at, 'revoked_at');
    const lastUsedAt = row.last_used_at?.toJSDate();
    return Object.freeze({
      kid: row.kid,
      owner: Object.freeze({ type: row.owner_type, id: row.owner_id }) as KeyOwner,
      alg: row.alg,
      jwk: Object.freeze(row.jwk),
      thumbprint: row.thumbprint,
      ...(row.name ? { name: row.name } : {}),
      ...(scope ? { scope } : {}),
      createdAt: instantOf(row.created_at, 'created_at'),
      ...(createdBy ? { createdBy } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(revokedAt ? { revokedAt } : {}),
      ...(lastUsedAt ? { lastUsedAt } : {}),
    }) as KeyRecord;
  }

  async revoke(owner: IdentityRef, kid: string, at: Date): Promise<'revoked' | 'already' | 'none'> {
    const row = await this.get(kid);
    if (!row || !sameRef(row.owner, owner)) {
      return 'none';
    }
    if (row.revokedAt) {
      return 'already';
    }
    const r = await AuthnKey.update({ revoked_at: DateTime.fromJSDate(at) })
      .where('kid', kid)
      .whereNull('revoked_at');
    return rowsAffected(r) > 0 ? 'revoked' : 'already';
  }

  async touch(kid: string, at: Date): Promise<void> {
    await AuthnKey.update({ last_used_at: DateTime.fromJSDate(at) }).where('kid', kid);
  }

  /** After the commit of the transaction open on `AuthnKey`'s connection, or at once outside one; dropped on a rollback. */
  afterCommit(cb: () => void | Promise<void>): Promise<void> {
    return modelDriver(AuthnKey).Transactions.afterCommit(cb);
  }
}
