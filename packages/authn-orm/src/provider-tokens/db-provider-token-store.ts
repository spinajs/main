import { randomInt } from 'node:crypto';

import { ProviderTokenStore } from '@spinajs/authn/contracts';
import type { IdentityRef, ProviderTokenRecord, ProviderTokenWrite } from '@spinajs/authn/contracts';
import '@spinajs/authn/register-schema';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable, PerChildInstance } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, UnexpectedServerError } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';
import { Orm, UniqueViolation } from '@spinajs/orm';
import { cipherKeyRingFrom } from '@spinajs/util/crypto';
import type { CipherKeyOptions, CipherKeyRing } from '@spinajs/util/crypto';

import { identityKey } from '../identity.js';
import { AuthnProviderToken } from '../models/AuthnProviderToken.js';
import { checkedMs, checkedText, dateOf, instant } from '../support/sql.js';
import { columnValues } from '../support/values.js';

const CONFIG_PATH = 'authn.providerTokens.encryptionKey';
/** Each retry means a parallel writer inserted, changed or removed the row between this call's read and write. */
const MAX_TRIES = 8;
const COLUMNS = ['identity', 'provider', 'subject', 'access_enc', 'access_expires_at', 'refresh_enc', 'key_id', 'scopes', 'revoked_at', 'revoked_reason', 'version', 'updated_at'] as const;
/** A new row's first version: random, so it differs from the version of a removed predecessor; 2^30 leaves 2^30 writes before `int` overflows. */
const FIRST_VERSION_MAX = 2 ** 30;

type TokenKind = 'access' | 'refresh';

/** One text for exactly one row and column: a provider name holds no "|", so the last "|" ends the identity. */
const cipherContext = (key: string, provider: string, which: TokenKind): string => `${key}|ptok:${provider}:${which}`;

/** Refuses "|", which `cipherContext` needs as its separator. */
function providerName(provider: unknown): string {
  const name = checkedText(provider, 64, 'DbProviderTokenStore: provider');
  if (name.includes('|')) throw new InvalidArgument('DbProviderTokenStore: provider must not contain "|"');
  return name;
}

function scopeList(scopes: readonly string[]): string {
  if (!Array.isArray(scopes)) throw new InvalidArgument('DbProviderTokenStore: scopes must be a list');
  for (const s of scopes) {
    if (/\s/.test(checkedText(s, Number.MAX_SAFE_INTEGER, 'DbProviderTokenStore: a scope'))) throw new InvalidArgument('DbProviderTokenStore: a scope must not contain white space');
  }
  return scopes.join(' ');
}

/**
 * `authn_provider_token`. Both tokens are encrypted with the context `identity|ptok:<provider>:<access|refresh>`, so a
 * cipher text copied into another row or column does not decrypt. No transaction: `saveIf`, `markRevoked` and
 * `dropAccessToken` are conditional updates on `version`, which settles concurrent refreshes across processes.
 */
@PerChildInstance()
@Injectable(ProviderTokenStore)
export class DbProviderTokenStore extends ProviderTokenStore {
  /** Never read: injecting it resolves the Orm, which binds the models, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  @Config(CONFIG_PATH)
  protected KeyOptions: CipherKeyOptions | undefined;

  @Logger('authn-orm')
  protected Log: Log;

  private keyRing: CipherKeyRing | null = null;

  protected get ring(): CipherKeyRing {
    this.keyRing ??= cipherKeyRingFrom(this.KeyOptions, CONFIG_PATH);
    return this.keyRing;
  }

  public async save(r: ProviderTokenWrite): Promise<ProviderTokenRecord> {
    const key = identityKey(r.identity);
    const provider = providerName(r.provider);
    const [fields, now] = this.columnsOf(key, provider, r);
    // spinajs-orm-ignore ORM102: a bounded retry of one conditional write, each try reads the row once
    for (let i = 0; i < MAX_TRIES; i++) {
      const rows = await this.rows(key, provider);
      const current = rows.find((x) => x.identity === key && x.provider === provider);
      // Only a collation that equates different keys (case, accents, trailing spaces on MySQL and MSSQL) returns a row
      // whose key is not this one; its primary key blocks the insert, so retrying cannot succeed.
      if (!current && rows.length > 0) {
        throw new InvalidOperation('DbProviderTokenStore.save: a row whose identity or provider the database collation treats as equal to this one (letter case, accents, trailing spaces) exists; give the key columns a binary collation');
      }
      if (!current) {
        const version = randomInt(1, FIRST_VERSION_MAX + 1);
        try {
          await AuthnProviderToken.insert({ identity: key, provider, ...fields, version, created_at: fields.updated_at });
          return this.recordOf(r, now, version);
        } catch (err) {
          if (!(err instanceof UniqueViolation)) throw err;
          continue;
        }
      }
      const version = Number(current.version) + 1;
      if ((await AuthnProviderToken.update({ ...fields, version }).where('identity', key).where('provider', provider).where('version', current.version)).RowsAffected === 1) {
        return this.recordOf(r, now, version);
      }
    }
    throw new UnexpectedServerError(`DbProviderTokenStore.save: the ${provider} row kept changing under this call`);
  }

  public async saveIf(r: ProviderTokenWrite, version: number): Promise<ProviderTokenRecord | null> {
    const key = identityKey(r.identity);
    const provider = providerName(r.provider);
    const [fields, now] = this.columnsOf(key, provider, r);
    const { RowsAffected } = await AuthnProviderToken.update({ ...fields, version: version + 1 })
      .where('identity', key)
      .where('provider', provider)
      .where('version', version);
    return RowsAffected === 1 ? this.recordOf(r, now, version + 1) : null;
  }

  public async get(identity: IdentityRef, provider: string): Promise<ProviderTokenRecord | null> {
    const key = identityKey(identity);
    const name = providerName(provider);
    const ring = this.ring;
    const r = await this.row(key, name);
    if (!r) return null;
    const open = (enc: string | null | undefined, which: TokenKind): string | null => {
      if (!enc) return null;
      try {
        return ring.decrypt(cipherContext(key, name, which), enc, r.key_id);
      } catch (err) {
        if (!(err instanceof InvalidArgument)) throw err;
        // Its key left `previous`, or the row was changed: the token reads as absent, so a new login or consent replaces the row.
        this.Log.warn({ provider: name, which, keyId: r.key_id }, 'authn-orm: the stored ${provider} ${which} token cannot be decrypted (key id ${keyId}) and reads as absent; see authn.providerTokens.encryptionKey.previous');
        return null;
      }
    };
    return Object.freeze({
      identity,
      provider: name,
      subject: r.subject,
      accessToken: open(r.access_enc, 'access'),
      accessTokenExpiresAt: r.access_expires_at ? dateOf(r.access_expires_at) : null,
      refreshToken: open(r.refresh_enc, 'refresh'),
      scopes: Object.freeze(r.scopes === '' ? [] : r.scopes.split(' ')),
      revokedAt: r.revoked_at ? dateOf(r.revoked_at) : null,
      revokedReason: r.revoked_reason ?? null,
      updatedAt: dateOf(r.updated_at),
      version: Number(r.version),
    });
  }

  public async remove(identity: IdentityRef, provider?: string): Promise<number> {
    const q = AuthnProviderToken.destroy().where('identity', identityKey(identity));
    if (provider !== undefined) q.where('provider', providerName(provider));
    return (await q).RowsAffected;
  }

  public async markRevoked(identity: IdentityRef, provider: string, reason: string, version: number): Promise<boolean> {
    const key = identityKey(identity);
    const name = providerName(provider);
    const now = instant(checkedMs(new Date(), 'DbProviderTokenStore.markRevoked: the clock'));
    const { RowsAffected } = await AuthnProviderToken.update(columnValues<AuthnProviderToken>({ access_enc: null, access_expires_at: null, refresh_enc: null, revoked_at: now, revoked_reason: checkedText(reason, 64, 'DbProviderTokenStore: reason'), version: version + 1, updated_at: now }))
      .where('identity', key)
      .where('provider', name)
      .where('version', version);
    return RowsAffected === 1;
  }

  public async dropAccessToken(identity: IdentityRef, provider: string, version: number): Promise<boolean> {
    const key = identityKey(identity);
    const name = providerName(provider);
    const now = instant(checkedMs(new Date(), 'DbProviderTokenStore.dropAccessToken: the clock'));
    const { RowsAffected } = await AuthnProviderToken.update(columnValues<AuthnProviderToken>({ access_enc: null, access_expires_at: null, version: version + 1, updated_at: now }))
      .where('identity', key)
      .where('provider', name)
      .where('version', version);
    return RowsAffected === 1;
  }

  private rows(key: string, provider: string) {
    return AuthnProviderToken.query().columns([...COLUMNS]).where('identity', key).where('provider', provider);
  }

  private async row(key: string, provider: string) {
    const rows = await this.rows(key, provider);
    // MySQL and MSSQL default collations ignore case: match exactly here.
    return rows.find((x) => x.identity === key && x.provider === provider);
  }

  /** The columns a save writes, and the time it writes as `updated_at`. */
  private columnsOf(key: string, provider: string, r: ProviderTokenWrite): [Partial<AuthnProviderToken>, Date] {
    checkedText(r.subject, 255, 'DbProviderTokenStore: subject');
    // Checked here so that the cipher's own refusal, which names its arguments, never reaches a caller.
    if (r.accessToken !== null) checkedText(r.accessToken, Number.MAX_SAFE_INTEGER, 'DbProviderTokenStore: accessToken');
    if (r.refreshToken !== null) checkedText(r.refreshToken, Number.MAX_SAFE_INTEGER, 'DbProviderTokenStore: refreshToken');
    const scopes = scopeList(r.scopes);
    const expiresMs = r.accessTokenExpiresAt ? checkedMs(r.accessTokenExpiresAt, 'DbProviderTokenStore: accessTokenExpiresAt') : null;
    const ring = this.ring;
    const seal = (plain: string | null, which: TokenKind): string | null => (plain === null ? null : ring.encrypt(cipherContext(key, provider, which), plain).enc);
    const now = new Date(checkedMs(new Date(), 'DbProviderTokenStore: the clock'));
    const fields = columnValues<AuthnProviderToken>({
      subject: r.subject,
      access_enc: seal(r.accessToken, 'access'),
      access_expires_at: expiresMs === null ? null : instant(expiresMs),
      refresh_enc: seal(r.refreshToken, 'refresh'),
      key_id: ring.currentKeyId,
      scopes,
      revoked_at: null,
      revoked_reason: null,
      updated_at: instant(now.getTime()),
    });
    return [fields, now];
  }

  /** What a write stored, read back without a query (a parallel remove may already have deleted the row). */
  private recordOf(r: ProviderTokenWrite, updatedAt: Date, version: number): ProviderTokenRecord {
    return Object.freeze({
      identity: r.identity,
      provider: r.provider,
      subject: r.subject,
      accessToken: r.accessToken,
      accessTokenExpiresAt: r.accessTokenExpiresAt ? new Date(r.accessTokenExpiresAt.getTime()) : null,
      refreshToken: r.refreshToken,
      scopes: Object.freeze([...r.scopes]),
      revokedAt: null,
      revokedReason: null,
      updatedAt,
      version,
    });
  }
}
