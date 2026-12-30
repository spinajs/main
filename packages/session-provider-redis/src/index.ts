import type { ChainableCommander, Redis } from 'ioredis';
import type { DateTime } from 'luxon';

import { SessionProvider, StoredSessionReader, encodeSessionData } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import { principalKey } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Autoinject, Injectable } from '@spinajs/di';
import { _check_arg, _is_string, chunk } from '@spinajs/util';
import { Logger, Log } from '@spinajs/log';
import { RedisSessionConnection } from './connection.js';

export { RedisSessionConnection } from './connection.js';
export * from './schemas/session-redis.configuration.js';

/** The JSON value of `session:<SessionId>`. */
interface IStoredSession {
  Subject: string;
  Impersonator?: string;
  State: string;
  Creation: string;
  Expiration?: string;
  Data: unknown;
  ExternalKey?: string;
  Tenant?: string;
}

type IndexRole = 'subject' | 'impersonator';

interface IIndexSet {
  key: string;
  role: IndexRole | 'external' | 'tenant';
}

/** A SessionId and the sets it was read from. */
interface IMember {
  id: string;
  sets: IIndexSet[];
}

interface IFound {
  /** Rows that belong to a set their id was found in, expired ones included. */
  rows: ISession[];
  /**
   * Rows that name someone else in the field of that set. Only a write outside the store leaves one, or a `save` that
   * changes the owner of an existing id (the session issuer never does); which of the two is the real owner cannot be told.
   */
  foreign: ISession[];
  /** Set and SessionId of the memberships whose row is gone or in `foreign`. */
  stale: [string, string][];
}

/** Sessions per MGET and MULTI: a queued session costs about 10 KB of heap, so one MULTI over a large set exhausts it. */
const BATCH = 1000;

/** Members of each index set that a save checks: it adds one and removes up to this many, so a set shrinks to little more than its live sessions. */
const SAMPLE = 10;

/** Compare-and-set: writes only when the key still holds the value touch read, so a deleted row stays deleted. */
const TOUCH_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
if ARGV[3] == '' then redis.call('PERSIST', KEYS[1]) else redis.call('PEXPIREAT', KEYS[1], ARGV[3]) end
return 1`;

/**
 * Session store on Redis: one JSON row per session, and sets of session ids per subject, impersonator, external key
 * and tenant. Liveness is always judged with `isExpired` in Node; the Redis TTL only frees memory.
 */
@Injectable(SessionProvider)
export class RedisSessionStore extends SessionProvider {
  @Logger('redis-session-store')
  protected Log: Log;

  @Autoinject(RedisSessionConnection)
  protected Connection: RedisSessionConnection;

  @Autoinject()
  protected Reader: StoredSessionReader;

  protected get Client(): Redis {
    return this.Connection.client;
  }

  public restore(sessionId: string): Promise<ISession | null> {
    return this.run(async () => {
      const raw = await this.Client.get(this.sessionKey(sessionId));
      if (!raw) {
        return null;
      }

      const session = this.toSession(sessionId, raw);
      // An ended or damaged row stays: another version may read it, and the TTL frees the key.
      return session && !this.isExpired(session) ? session : null;
    });
  }

  public save(session: ISession): Promise<void> {
    return this.run(async () => {
      if (session.Expiration === undefined) {
        this.applyInitialExpiration(session);
      }

      const key = this.sessionKey(session.SessionId);
      const previousRaw = await this.Client.get(key);
      const previous = previousRaw ? this.toSession(session.SessionId, previousRaw) : null;

      const stored: IStoredSession = {
        Subject: principalKey(session.Subject),
        Impersonator: session.Impersonator ? principalKey(session.Impersonator) : undefined,
        State: session.State,
        Creation: session.Creation.toISO()!,
        Expiration: session.Expiration ? session.Expiration.toISO()! : undefined,
        Data: encodeSessionData(session.Data),
        ...(session.ExternalKey !== undefined ? { ExternalKey: session.ExternalKey } : {}),
        ...(session.Tenant !== undefined ? { Tenant: session.Tenant } : {}),
      };

      const sets = this.indexSetsOf(session).map((s) => s.key);
      const dead = await this.sampleDead(sets, session.SessionId);
      await this.Connection.transaction((multi) => {
        multi.set(key, JSON.stringify(stored));
        this.expireAt(multi, key, session.Expiration);
        for (const set of sets) {
          multi.sadd(set, session.SessionId);
        }
        for (const old of previous ? this.indexSetsOf(previous) : []) {
          if (!sets.includes(old.key)) {
            multi.srem(old.key, session.SessionId);
          }
        }
        this.prune(multi, dead);
      });
    });
  }

  /** Update-only: the script writes over the value `read` got and nothing else, so a session ended meanwhile stays ended (SR-07). */
  public touch(session: ISession, only?: string): Promise<boolean> {
    const key = this.sessionKey(session.SessionId);

    return this.run(() =>
      this.renewStored(
        session,
        only,
        async () => {
          const raw = await this.Client.get(key);
          const row = raw ? this.toSession(session.SessionId, raw) : null;
          return raw && row ? { raw, session: row } : null;
        },
        async ({ raw }, next) => {
          const value = JSON.stringify({ ...(JSON.parse(raw) as IStoredSession), Expiration: next.Expiration?.toISO(), Data: encodeSessionData(next.Data) });
          const written = await this.Client.eval(TOUCH_SCRIPT, 1, key, raw, value, next.Expiration ? String(next.Expiration.toMillis()) : '');
          return Number(written) === 1;
        },
      ),
    );
  }

  public delete(sessionId: string): Promise<boolean> {
    return this.run(async () => {
      const key = this.sessionKey(sessionId);
      const raw = await this.Client.get(key);
      const row = raw ? this.toSession(sessionId, raw) : null;

      const [deleted] = await this.Connection.transaction((multi) => {
        multi.del(key);
        for (const set of row ? this.indexSetsOf(row) : []) {
          multi.srem(set.key, sessionId);
        }
      });
      return Number(deleted) === 1;
    });
  }

  /** Rows of another owner found in the sets are deleted too, without counting them (see IFound). */
  public deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    return this.run(() => this.revoke(this.subjectSets(subject, opts?.includeImpersonations), opts?.except));
  }

  public listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return this.run(async () => {
      const live: ISession[] = [];
      for (const batch of chunk(await this.members(this.subjectSets(subject, opts?.includeImpersonations)), BATCH)) {
        const found = await this.lookup(batch);
        live.push(...found.rows.filter((row) => !this.isExpired(row)));
        await this.drop({ ...found, rows: [] });
      }
      return live;
    });
  }

  /** As deleteBySubject, over the external set. */
  public async deleteByExternalKey(externalKey: string): Promise<number> {
    _check_arg(_is_string())(externalKey, 'externalKey');
    return this.run(() => this.revoke([{ key: this.externalIndexKey(externalKey), role: 'external' }]));
  }

  /** As deleteBySubject, over the tenant set. */
  public override async deleteByTenant(tenant: string): Promise<number> {
    _check_arg(_is_string())(tenant, 'tenant');
    return this.run(() => this.revoke([{ key: this.tenantIndexKey(tenant), role: 'tenant' }]));
  }

  public truncate(): Promise<void> {
    return this.run(async () => {
      const prefix = this.Client.options.keyPrefix ?? '';
      // ioredis prefixes neither the pattern nor the keys of a SCAN; glob characters in the prefix must match literally.
      const literal = prefix.replace(/[\\*?[\]]/g, '\\$&');
      for (const pattern of this.keyPatterns()) {
        const batches: AsyncIterable<string[]> = this.Client.scanStream({ match: `${literal}${pattern}`, count: 500 });
        for await (const keys of batches) {
          if (keys.length > 0) {
            await this.Client.del(keys.map((key) => key.slice(prefix.length)));
          }
        }
      }
    });
  }

  protected sessionKey(sessionId: string): string {
    return `session:${sessionId}`;
  }

  protected indexKey(role: IndexRole, ref: IdentityRef): string {
    return `session:${role}:${principalKey(ref)}`;
  }

  protected externalIndexKey(externalKey: string): string {
    return `session:external:${externalKey}`;
  }

  protected tenantIndexKey(tenant: string): string {
    return `session:tenant:${tenant}`;
  }

  protected indexSetsOf(session: ISession): IIndexSet[] {
    const sets: IIndexSet[] = [{ key: this.indexKey('subject', session.Subject), role: 'subject' }];
    if (session.Impersonator) {
      sets.push({ key: this.indexKey('impersonator', session.Impersonator), role: 'impersonator' });
    }
    if (session.ExternalKey !== undefined) {
      sets.push({ key: this.externalIndexKey(session.ExternalKey), role: 'external' });
    }
    if (session.Tenant !== undefined) {
      sets.push({ key: this.tenantIndexKey(session.Tenant), role: 'tenant' });
    }
    return sets;
  }

  private subjectSets(subject: IdentityRef, includeImpersonations: boolean | undefined): IIndexSet[] {
    const sets: IIndexSet[] = [{ key: this.indexKey('subject', subject), role: 'subject' }];
    if (includeImpersonations === true) {
      sets.push({ key: this.indexKey('impersonator', subject), role: 'impersonator' });
    }
    return sets;
  }

  /**
   * Ends every session of the sets, repeated until no new member shows up, so a row saved during the call (a rotation
   * racing a ban) also ends. Answers how many were live when read.
   */
  private async revoke(sets: IIndexSet[], except?: string): Promise<number> {
    const seen = new Set<string>();
    let count = 0;

    for (;;) {
      const fresh = (await this.members(sets)).filter(({ id }) => id !== except && !seen.has(id));
      if (fresh.length === 0) {
        return count;
      }
      for (const batch of chunk(fresh, BATCH)) {
        batch.forEach(({ id }) => seen.add(id));
        count += await this.drop(await this.lookup(batch));
      }
    }
  }

  private async members(sets: IIndexSet[]): Promise<IMember[]> {
    const members = new Map<string, IMember>();
    for (const set of sets) {
      for (const id of await this.Client.smembers(set.key)) {
        const known = members.get(id);
        if (known) {
          known.sets.push(set);
        } else {
          members.set(id, { id, sets: [set] });
        }
      }
    }
    return [...members.values()];
  }

  /**
   * The rows of `members`, read in one MGET. A row this process cannot tie to its set stays there and is in no list:
   * without the membership no revocation finds it, also not in a process that can read it.
   */
  protected async lookup(members: IMember[]): Promise<IFound> {
    const found: IFound = { rows: [], foreign: [], stale: [] };
    const values = await this.Client.mget(members.map(({ id }) => this.sessionKey(id)));
    members.forEach(({ id, sets }, i) => {
      const raw = values[i];
      const row = raw ? this.toSession(id, raw) : null;
      const own = row ? this.indexSetsOf(row) : [];
      if (row && sets.some((set) => own.some(({ key }) => key === set.key))) {
        found.rows.push(row);
        return;
      }
      const foreign = row !== null && sets.some((set) => own.some(({ role }) => role === set.role));
      if (foreign) {
        found.foreign.push(row);
      }
      if (foreign || !raw) {
        sets.forEach((set) => found.stale.push([set.key, id]));
      }
    });
    return found;
  }

  /**
   * Deletes the rows and the stale memberships in one MULTI: a row that lost its memberships first could be renewed, and
   * no revocation would find it again. Answers how many of `rows` were live.
   */
  private async drop({ rows, foreign, stale }: IFound): Promise<number> {
    const doomed = [...rows, ...foreign];
    if (doomed.length === 0 && stale.length === 0) {
      return 0;
    }

    // Every DEL is queued before the first SREM, so reply `i` belongs to `rows[i]`.
    const replies = await this.Connection.transaction((multi) => {
      doomed.forEach((row) => multi.del(this.sessionKey(row.SessionId)));
      this.prune(multi, [...doomed.flatMap((row) => this.indexSetsOf(row).map((set): [string, string] => [set.key, row.SessionId])), ...stale]);
    });
    return rows.filter((row, i) => Number(replies[i]) === 1 && !this.isExpired(row)).length;
  }

  /** Set and SessionId of sampled members whose row is gone: Redis drops an expired row, never its memberships. */
  private async sampleDead(sets: string[], except: string): Promise<[string, string][]> {
    const samples = await Promise.all(sets.map((set) => this.Client.srandmember(set, SAMPLE)));
    // ioredis-mock, which applications use in their tests, answers null for a missing set.
    const sampled = samples.flatMap((ids, i) => (ids ?? []).filter((id) => id !== except).map((id): [string, string] => [sets[i], id]));
    if (sampled.length === 0) {
      return [];
    }
    const values = await this.Client.mget(sampled.map(([, id]) => this.sessionKey(id)));
    return sampled.filter((_, i) => values[i] === null);
  }

  protected prune(multi: ChainableCommander, stale: [string, string][]): void {
    for (const [set, id] of stale) {
      multi.srem(set, id);
    }
  }

  /** Patterns (without the connection keyPrefix) covering session rows and every kind of index set. */
  protected keyPatterns(): string[] {
    const any: IdentityRef = { type: '*', id: '*' };
    return [...new Set([this.sessionKey('*'), this.indexKey('subject', any), this.indexKey('impersonator', any), this.externalIndexKey('*'), this.tenantIndexKey('*')])];
  }

  /** The session of a stored value, expired when a field cannot be read; null for a value that is no JSON object or has no readable Subject. */
  protected toSession(sessionId: string, raw: string): ISession | null {
    let stored: IStoredSession | null = null;
    try {
      stored = JSON.parse(raw) as IStoredSession | null;
    } catch {
      // Not logged: the error quotes the stored value.
    }
    if (!stored || typeof stored !== 'object') {
      this.Log.warn('A stored session value is not a JSON object; it is skipped');
      return null;
    }

    return this.Reader.read({ ...stored, SessionId: sessionId });
  }

  protected expireAt(multi: ChainableCommander, key: string, expiration: DateTime | undefined): void {
    if (expiration !== undefined) {
      multi.pexpireat(key, expiration.toMillis());
    } else {
      multi.persist(key);
    }
  }

  /** Every public method that talks to Redis runs its body here: an error of ioredis holds session keys and stored values. */
  protected run<T>(fn: () => Promise<T>): Promise<T> {
    return this.Connection.run(fn);
  }
}
