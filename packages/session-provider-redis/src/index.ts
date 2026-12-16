import { Redis, RedisOptions } from 'ioredis';
import type { ChainableCommander } from 'ioredis';
import { DateTime } from 'luxon';

import { SessionProvider, UserSession, encodeSessionData, decodeSessionData } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import { parsePrincipalKey, principalKey } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Config } from '@spinajs/configuration';
import '@spinajs/authn-session/register-schema';
import { Logger, Log } from '@spinajs/log';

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

/** Compare-and-set: writes only when the key still holds the value touch read, so a deleted row stays deleted. */
const TOUCH_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
if ARGV[3] == '' then redis.call('PERSIST', KEYS[1]) else redis.call('PEXPIREAT', KEYS[1], ARGV[3]) end
return 1`;

const TOUCH_ATTEMPTS = 10;

const sameRef = (a: IdentityRef | undefined, b: IdentityRef) => !!a && a.type === b.type && a.id === b.id;

/** Inverse of principalKey; undefined for any text principalKey never writes, which a revocation's equality could not match. */
const refOf = (key: unknown): IdentityRef | undefined => (typeof key === 'string' ? parsePrincipalKey(key) : undefined);

function unreadableRevocationField(stored: IStoredSession): 'Impersonator' | 'ExternalKey' | 'Tenant' | undefined {
  if (stored.Impersonator !== undefined && !refOf(stored.Impersonator)?.id) {
    return 'Impersonator';
  }
  if (stored.ExternalKey !== undefined && typeof stored.ExternalKey !== 'string') {
    return 'ExternalKey';
  }
  return stored.Tenant !== undefined && typeof stored.Tenant !== 'string' ? 'Tenant' : undefined;
}

/** JSON.parse's SyntaxError and the Map reader's TypeError quote the stored value; decodeSessionData's InvalidArgument names only a type. */
function withoutStoredText(err: unknown, message: string): unknown {
  if (err instanceof SyntaxError) {
    return new SyntaxError(message);
  }
  return err instanceof TypeError ? new TypeError(message) : err;
}

/**
 * ioredis copies a failed command's arguments onto its error as `command`, and onto each queued
 * error of a transaction in `previousErrors`: session keys, stored values, the AUTH password.
 * There is no client option to leave them out.
 */
function withoutCommand<T>(err: T): T {
  if (err instanceof Error) {
    Reflect.deleteProperty(err, 'command');
    if ('previousErrors' in err && Array.isArray(err.previousErrors)) {
      for (const previous of err.previousErrors) {
        if (previous instanceof Error) {
          Reflect.deleteProperty(previous, 'command');
        }
      }
    }
  }
  return err;
}

/**
 * Redis-backed session store (ioredis).
 *
 * Keys (under the connection `keyPrefix`):
 *  - `session:<SessionId>`: the row as JSON, with Subject / Impersonator as
 *    principal keys and State; PEXPIREAT at its Expiration
 *  - `session:subject:<principalKey>`, `session:impersonator:<principalKey>`:
 *    sets of SessionIds (SR-06); dead members are pruned when met
 *  - `session:external:<ExternalKey>`: the same for the rows of one IdP
 *    session, read by deleteByExternalKey (back-channel logout)
 *  - `session:tenant:<Tenant>`: the same for the rows bound to one tenant,
 *    read by deleteByTenant
 *
 * Liveness is always judged with `isExpired` in Node; the Redis TTL only frees
 * memory.
 */
@Injectable(SessionProvider)
export class RedisSessionStore extends SessionProvider {
  @Logger('redis-session-store')
  protected Log: Log;

  @Config('authn.session.redis')
  protected RedisConfig: RedisOptions;

  protected Client: Redis;

  public async resolve() {
    this.Client = this.createClient();
    this.Client.on('error', (err: Error) => this.Log.error(withoutCommand(err), 'Redis connection error'));
  }

  public async dispose() {
    if (!this.Client) {
      return;
    }
    try {
      await this.Client.quit();
    } catch {
      this.Client.disconnect();
    }
  }

  public restore(sessionId: string): Promise<ISession | null> {
    return this.run(async () => {
      const raw = await this.Client.get(this.sessionKey(sessionId));
      if (!raw) {
        return null;
      }

      const session = this.toSession(sessionId, raw);
      if (!session) {
        return null;
      }

      if (this.isExpired(session)) {
        await this.delete(sessionId);
        return null;
      }

      return session;
    });
  }

  public save(session: ISession): Promise<void> {
    return this.run(async () => {
      if (session.Expiration === undefined) {
        this.applyInitialExpiration(session);
      }

      const key = this.sessionKey(session.SessionId);
      const previousRaw = await this.Client.get(key);
      const previous = previousRaw ? this.toSession(session.SessionId, previousRaw, true) : null;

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
      const multi = this.Client.multi().set(key, JSON.stringify(stored));
      this.expireAt(multi, key, session.Expiration);
      for (const set of sets) {
        multi.sadd(set, session.SessionId);
      }
      for (const old of previous ? this.indexSetsOf(previous) : []) {
        if (!sets.includes(old.key)) {
          multi.srem(old.key, session.SessionId);
        }
      }
      await this.exec(multi);
    });
  }

  /**
   * Update-only: renews the STORED row of a session that still exists, is
   * live and is stored in the caller's State (SR-07), and writes the view's
   * Data, through a compare-and-set on the value it read; a lost race reads
   * again. The view's Expiration and Creation are never read.
   */
  public touch(session: ISession): Promise<boolean> {
    return this.run(async () => {
      const key = this.sessionKey(session.SessionId);

      for (let attempt = 0; attempt < TOUCH_ATTEMPTS; attempt++) {
        const raw = await this.Client.get(key);
        const row = raw ? this.toSession(session.SessionId, raw, true) : null;
        if (!raw || !row || row.State !== session.State || this.isExpired(row)) {
          return false;
        }
        const storedRow = JSON.parse(raw) as IStoredSession;
        if (!this.hasReadableCreation(storedRow)) {
          return false;
        }

        // Renewed from `raw`, the value the script compares, so a concurrent write cannot slip in. The row keeps its
        // own identity fields; a pending row also keeps its stored expiration verbatim (A09).
        const renewed = new UserSession({ ...row, Data: session.Data });
        this.applyRenewedExpiration(renewed);
        const pending = row.State === 'pending';
        const expiration = pending ? row.Expiration : renewed.Expiration;
        const next = JSON.stringify({ ...storedRow, Expiration: pending ? storedRow.Expiration : (renewed.Expiration?.toISO() ?? undefined), Data: encodeSessionData(renewed.Data) });
        const written = await this.Client.eval(TOUCH_SCRIPT, 1, key, raw, next, expiration ? String(expiration.toMillis()) : '');
        if (Number(written) === 1) {
          if (pending) {
            return false;
          }
          session.Expiration = renewed.Expiration;
          return !this.expirationEquals(row.Expiration, renewed.Expiration);
        }
      }

      throw new Error(`Session touch lost ${TOUCH_ATTEMPTS} races in a row`);
    });
  }

  public delete(sessionId: string): Promise<boolean> {
    return this.run(async () => {
      const key = this.sessionKey(sessionId);
      const raw = await this.Client.get(key);
      // Quiet: this read only finds the index sets, and restore deletes through here a row it has just logged.
      const row = raw ? this.toSession(sessionId, raw, true, true) : null;

      const multi = this.Client.multi().del(key);
      for (const set of row ? this.indexSetsOf(row) : []) {
        multi.srem(set.key, sessionId);
      }
      const [deleted] = await this.exec(multi);
      return deleted === 1;
    });
  }

  /**
   * List-then-delete over the index sets, repeated until no new member shows
   * up, so a row saved during the call (a rotation racing a ban) also ends.
   * Only rows that are live when read count.
   */
  public deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    return this.run(async () => {
      const seen = new Set<string>();
      let count = 0;

      for (;;) {
        const found = await this.lookup(subject, opts?.includeImpersonations, (id) => id !== opts?.except && !seen.has(id));
        if (found.ids.length === 0) {
          return count;
        }
        found.ids.forEach((id) => seen.add(id));

        const multi = this.Client.multi();
        for (const row of [...found.rows, ...found.foreign]) {
          multi.del(this.sessionKey(row.SessionId));
          for (const set of this.indexSetsOf(row)) {
            multi.srem(set.key, row.SessionId);
          }
        }
        this.prune(multi, found.stale);
        const results = await this.exec(multi);

        // Each matched row queued its DEL first, then its SREMs; the foreign rows follow and are not counted.
        let at = 0;
        for (const row of found.rows) {
          if (Number(results[at]) === 1 && !this.isExpired(row)) {
            count++;
          }
          at += 1 + this.indexSetsOf(row).length;
        }
      }
    });
  }

  public listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return this.run(async () => {
      const found = await this.lookup(subject, opts?.includeImpersonations, () => true);
      const live = found.rows.filter((s) => !this.isExpired(s));
      const expired = [...found.rows.filter((s) => this.isExpired(s)), ...found.foreign];

      if (expired.length > 0 || found.stale.length > 0) {
        const multi = this.Client.multi();
        for (const row of expired) {
          multi.del(this.sessionKey(row.SessionId));
          for (const set of this.indexSetsOf(row)) {
            multi.srem(set.key, row.SessionId);
          }
        }
        this.prune(multi, found.stale);
        await this.exec(multi);
      }

      return live;
    });
  }

  /**
   * List-then-delete over the external set, repeated as deleteBySubject. Members whose row is gone or has no key are
   * pruned. A row that carries another key is deleted without counting it: only a write outside the store leaves one
   * in this set, or a `save` that changes the owner of an existing id (the session issuer never does; it always saves
   * under a new id), and the revocation cannot tell which key is the real one.
   */
  public deleteByExternalKey(externalKey: string): Promise<number> {
    return this.run(() => this.deleteIndexed(this.externalIndexKey(externalKey), (row) => row.ExternalKey, externalKey));
  }

  /** As deleteByExternalKey, over the tenant set. */
  public override deleteByTenant(tenant: string): Promise<number> {
    if (typeof tenant !== 'string') {
      return Promise.reject(new InvalidArgument(`RedisSessionStore: the tenant of deleteByTenant must be text, got ${String(tenant)}`));
    }
    return this.run(() => this.deleteIndexed(this.tenantIndexKey(tenant), (row) => row.Tenant, tenant));
  }

  /**
   * List-then-delete over one index set until no new member shows up. Members whose row is gone or has no `keyOf` are
   * pruned; a row whose `keyOf` is another key is deleted without counting it.
   */
  protected async deleteIndexed(set: string, keyOf: (row: ISession) => string | undefined, key: string): Promise<number> {
    const seen = new Set<string>();
    let count = 0;

    for (;;) {
      const ids = (await this.Client.smembers(set)).filter((id) => !seen.has(id));
      if (ids.length === 0) {
        return count;
      }
      ids.forEach((id) => seen.add(id));

      const values = await this.Client.mget(...ids.map((id) => this.sessionKey(id)));
      const rows: ISession[] = [];
      const foreign: ISession[] = [];
      const stale: [string, string][] = [];
      ids.forEach((id, i) => {
        const raw = values[i];
        const row = raw ? this.toSession(id, raw, true) : null;
        if (row && keyOf(row) === key) {
          rows.push(row);
          return;
        }
        if (row && keyOf(row) !== undefined) {
          foreign.push(row);
        }
        stale.push([set, id]);
      });

      const multi = this.Client.multi();
      for (const row of [...rows, ...foreign]) {
        multi.del(this.sessionKey(row.SessionId));
        for (const s of this.indexSetsOf(row)) {
          multi.srem(s.key, row.SessionId);
        }
      }
      this.prune(multi, stale);
      const results = await this.exec(multi);

      let at = 0;
      for (const row of rows) {
        if (Number(results[at]) === 1 && !this.isExpired(row)) {
          count++;
        }
        at += 1 + this.indexSetsOf(row).length;
      }
    }
  }

  public truncate(): Promise<void> {
    return this.run(async () => {
      // Only keys this store owns (session rows and index sets); never a blind FLUSHDB.
      await this.scanSessionKeys(async (keys) => {
        await this.Client.del(...keys);
      }, this.keyPatterns());
    });
  }

  protected createClient(): Redis {
    // The whole config object goes to ioredis (host, port, password, db, keyPrefix, tls, ...).
    return new Redis(this.RedisConfig ?? {});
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

  /**
   * Members of the subject's sets that pass `accept`, read in one MGET:
   * `rows` are the rows that belong to the subject (expired ones included),
   * `foreign` the rows that name another principal in the field of the set
   * they were found in (only a write outside the store leaves one, or a
   * `save` that changes the owner of an existing id, which the session
   * issuer never does as it always saves under a new id; callers delete
   * them), `stale` the memberships whose row is gone, unreadable or not the
   * subject's.
   */
  protected async lookup(
    subject: IdentityRef,
    includeImpersonations: boolean | undefined,
    accept: (id: string) => boolean,
  ): Promise<{ ids: string[]; rows: ISession[]; foreign: ISession[]; stale: [string, string][] }> {
    const sets: IIndexSet[] = [{ key: this.indexKey('subject', subject), role: 'subject' }];
    if (includeImpersonations === true) {
      sets.push({ key: this.indexKey('impersonator', subject), role: 'impersonator' });
    }

    const sources = new Map<string, IIndexSet[]>();
    for (const set of sets) {
      for (const id of await this.Client.smembers(set.key)) {
        if (accept(id)) {
          sources.set(id, [...(sources.get(id) ?? []), set]);
        }
      }
    }

    const ids = [...sources.keys()];
    if (ids.length === 0) {
      return { ids, rows: [], foreign: [], stale: [] };
    }

    const values = await this.Client.mget(...ids.map((id) => this.sessionKey(id)));
    const rows: ISession[] = [];
    const foreign: ISession[] = [];
    const stale: [string, string][] = [];
    ids.forEach((id, i) => {
      const raw = values[i];
      const row = raw ? this.toSession(id, raw, true) : null;
      let matched = false;
      let named = false;
      for (const set of sources.get(id)!) {
        const ref = set.role === 'subject' ? row?.Subject : row?.Impersonator;
        if (sameRef(ref, subject)) {
          matched = true;
        } else {
          named ||= ref !== undefined;
          stale.push([set.key, id]);
        }
      }
      if (matched) {
        rows.push(row!);
      } else if (named) {
        foreign.push(row!);
      }
    });

    return { ids, rows, foreign, stale };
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

  /** Runs `each` on every batch of keys matching `patterns`, with the connection keyPrefix stripped (the client adds it back). */
  protected async scanSessionKeys(each: (keys: string[]) => Promise<void>, patterns: string[] = this.keyPatterns()): Promise<void> {
    const prefix = this.Client.options.keyPrefix ?? '';
    // SCAN patterns and replies are not prefixed by ioredis; glob characters in the prefix must match literally.
    const escapedPrefix = prefix.replace(/[\\*?[\]]/g, '\\$&');
    const seen = new Set<string>();
    for (const pattern of patterns) {
      let cursor = '0';
      do {
        const [next, keys] = await this.Client.scan(cursor, 'MATCH', `${escapedPrefix}${pattern}`, 'COUNT', 500);
        cursor = next;
        const fresh = keys.filter((k) => !seen.has(k));
        fresh.forEach((k) => seen.add(k));
        if (fresh.length > 0) {
          await each(fresh.map((k) => (prefix && k.startsWith(prefix) ? k.slice(prefix.length) : k)));
        }
      } while (cursor !== '0');
    }
  }

  /**
   * The session of a stored value; null for a value without a readable Subject.
   * `lenient` (lookups, touch): an unparseable value is absent, and a row whose
   * Data does not decode keeps the owner its fields give with an empty Data, so
   * one bad row cannot make a revokeAll throw. `quiet`: an unreadable
   * Expiration is not logged.
   */
  protected toSession(sessionId: string, raw: string, lenient = false, quiet = false): ISession | null {
    let stored: IStoredSession;
    let data: Map<string, unknown>;
    try {
      stored = JSON.parse(raw) as IStoredSession;
      if (!stored || typeof stored !== 'object') {
        // The session id is the storage key of a bearer credential, so neither line names it; the subject is not read yet.
        throw new Error('A stored session value is not a JSON object');
      }
    } catch (err) {
      if (!lenient) {
        throw withoutStoredText(err, 'A stored session value is not JSON');
      }
      this.Log.warn('A stored session value is not a JSON object; it is skipped');
      return null;
    }

    const subject = refOf(stored.Subject);
    if (!subject) {
      return null;
    }

    try {
      data = decodeSessionData(stored.Data);
    } catch (err) {
      if (!lenient) {
        throw withoutStoredText(err, `A session of ${stored.Subject} has Data that does not decode`);
      }
      this.Log.warn(`A session of ${stored.Subject} has Data that does not decode; it is read with an empty Data`);
      data = new Map();
    }

    return new UserSession({
      SessionId: sessionId,
      Subject: subject,
      Impersonator: refOf(stored.Impersonator),
      State: stored.State === 'active' ? 'active' : 'pending',
      Creation: this.creationOf(stored.Creation),
      Expiration: this.expirationOf(stored, quiet),
      Data: data,
      ExternalKey: typeof stored.ExternalKey === 'string' ? stored.ExternalKey : undefined,
      Tenant: typeof stored.Tenant === 'string' ? stored.Tenant : undefined,
    });
  }

  /**
   * Revocations find a row by its Impersonator, ExternalKey and Tenant: one present but
   * unreadable would leave the session live after its revocation, so the row
   * counts as expired. Only an absent field means none.
   */
  protected expirationOf(stored: IStoredSession, quiet: boolean): DateTime | undefined {
    const field = unreadableRevocationField(stored);
    if (field === undefined) {
      return stored.Expiration === undefined ? undefined : this.instant(stored.Expiration, stored.Subject, quiet);
    }
    if (!quiet) {
      this.Log.warn(`A session of ${stored.Subject} has an ${field} the store cannot read; it is treated as expired`);
    }
    return DateTime.fromMillis(0);
  }

  /** Only an absent Expiration means "never": a present value that is not ISO text naming a valid instant counts as already passed. */
  protected instant(value: unknown, subject: string, quiet = false): DateTime {
    // luxon reads the number 2099 as the ISO year 2099; the store only ever writes text.
    const at = typeof value === 'string' ? DateTime.fromISO(value) : undefined;
    if (at?.isValid) {
      return at;
    }
    if (!quiet) {
      // The session id is the storage key of a bearer credential: the warning names the subject only.
      this.Log.warn(`A session of ${subject} has an Expiration that is not an ISO 8601 instant; it is treated as expired`);
    }
    return DateTime.fromMillis(0);
  }

  /** An unreadable Creation is past every lifetime cap; left invalid, SlidingCappedExpiration renews to an invalid instant that touch writes as "never". */
  protected creationOf(value: unknown): DateTime {
    const at = typeof value === 'string' ? DateTime.fromISO(value) : undefined;
    return at?.isValid ? at : DateTime.fromMillis(0);
  }

  protected expireAt(multi: ChainableCommander, key: string, expiration: DateTime | undefined): void {
    if (expiration !== undefined) {
      multi.pexpireat(key, expiration.toMillis());
    } else {
      multi.persist(key);
    }
  }

  /** Every public method that talks to Redis runs its body here, so its own later calls cannot skip the strip. */
  protected async run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw withoutCommand(err);
    }
  }

  protected async exec(multi: ChainableCommander): Promise<unknown[]> {
    const results = (await multi.exec()) ?? [];
    const failed = results.find(([err]) => err);
    if (failed) {
      throw failed[0];
    }
    return results.map(([, value]) => value);
  }

  protected expirationEquals(a: DateTime | undefined, b: DateTime | undefined): boolean {
    if (a === undefined || b === undefined) {
      return a === b;
    }
    return a.toMillis() === b.toMillis();
  }

  /**
   * Without it touch has nothing to renew from (a capped cap would be written as no expiration). Judged on the
   * stored text, so it holds whatever instant a read maps an unreadable Creation to.
   */
  protected hasReadableCreation(stored: IStoredSession): boolean {
    return typeof stored.Creation === 'string' && DateTime.fromISO(stored.Creation).isValid;
  }
}
