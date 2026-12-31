import { randomUUID } from 'node:crypto';
import { Autoinject, Injectable } from '@spinajs/di';
import { EmailVerificationStore } from '@spinajs/email-verification';
import type { CachedVerdict, ListEntry, ListKind } from '@spinajs/email-verification';
import { chunk } from '@spinajs/util';
import { RedisEmailVerificationConnection } from './connection.js';

export { RedisEmailVerificationConnection } from './connection.js';

const INDEX = 'lists';
const VERSION = 'internal:listVersion';
const BATCH = 1000;
const TMP_TTL_MS = 3_600_000;
const VERDICTS = new Set(['allow', 'refuse', 'unknown']);

/**
 * Redis-backed store (ioredis). One set per list source, plus an index set of sources.
 * replaceSource builds a temporary set and RENAMEs it over the live one, so a reader
 * sees the old set or the new set.
 */
@Injectable(EmailVerificationStore)
export class RedisEmailVerificationStore extends EmailVerificationStore {
  @Autoinject(RedisEmailVerificationConnection)
  protected Connection: RedisEmailVerificationConnection;

  public async getVerdict(verifier: string, domain: string): Promise<CachedVerdict | null> {
    const raw = await this.Connection.run((client) => client.get(`verdict:${verifier}:${domain}`));
    if (raw === null) return null;
    try {
      const parsed = JSON.parse(raw) as CachedVerdict | null;
      return parsed && VERDICTS.has(parsed.result) ? parsed : null;
    } catch {
      return null;
    }
  }

  public async setVerdict(verifier: string, domain: string, verdict: CachedVerdict, ttlSeconds: number): Promise<void> {
    if (ttlSeconds <= 0) return;
    await this.Connection.run((client) => client.set(`verdict:${verifier}:${domain}`, JSON.stringify(verdict), 'PX', ttlSeconds * 1000));
  }

  public loadLists(): Promise<ListEntry[]> {
    return this.Connection.run(async (client) => {
      const entries: ListEntry[] = [];
      for (const m of await client.smembers(INDEX)) {
        const [kind, source] = this.splitMember(m);
        for (const domain of await client.smembers(this.listKey(kind, source))) entries.push({ domain, kind, source });
      }
      return entries;
    });
  }

  public async listVersion(): Promise<string> {
    return (await this.Connection.run((client) => client.get(VERSION))) ?? '0';
  }

  public async upsertEntries(entries: readonly ListEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const bySource = new Map<string, { kind: ListKind; source: string; domains: string[] }>();
    for (const e of entries) {
      const m = this.member(e.kind, e.source);
      let group = bySource.get(m);
      if (!group) bySource.set(m, (group = { kind: e.kind, source: e.source, domains: [] }));
      group.domains.push(e.domain);
    }
    await this.Connection.transaction((tx) => {
      for (const [m, g] of bySource) {
        for (const part of chunk(g.domains, BATCH)) tx.sadd(this.listKey(g.kind, g.source), ...part);
        tx.sadd(INDEX, m);
      }
      tx.incr(VERSION);
    });
  }

  public async removeEntries(kind: ListKind, domains: readonly string[], source: string): Promise<void> {
    await this.Connection.transaction((tx) => {
      for (const part of chunk([...domains], BATCH)) tx.srem(this.listKey(kind, source), ...part);
      tx.incr(VERSION);
    });
  }

  public async replaceSource(source: string, kind: ListKind, domains: readonly string[]): Promise<void> {
    const key = this.listKey(kind, source);
    if (domains.length === 0) {
      await this.Connection.transaction((tx) => tx.del(key).srem(INDEX, this.member(kind, source)).incr(VERSION));
      return;
    }
    const tmp = `${key}:tmp:${randomUUID()}`;
    try {
      let first = true;
      for (const part of chunk([...domains], BATCH)) {
        await this.Connection.transaction((tx) => {
          tx.sadd(tmp, ...part);
          // The TTL goes in with the first batch so a crash mid-load cannot leave the temporary set forever.
          if (first) tx.pexpire(tmp, TMP_TTL_MS);
        });
        first = false;
      }
      await this.Connection.transaction((tx) => tx.rename(tmp, key).persist(key).sadd(INDEX, this.member(kind, source)).incr(VERSION));
    } catch (err) {
      await this.Connection.run((client) => client.del(tmp)).catch(() => undefined);
      throw err;
    }
  }

  public getMeta(key: string): Promise<string | null> {
    return this.Connection.run((client) => client.get(`meta:${key}`));
  }

  public async setMeta(key: string, value: string): Promise<void> {
    await this.Connection.run((client) => client.set(`meta:${key}`, value));
  }

  private listKey(kind: ListKind, source: string): string {
    return `list:${kind}:${source}`;
  }

  private member(kind: ListKind, source: string): string {
    return `${kind}:${source}`;
  }

  private splitMember(m: string): [ListKind, string] {
    const at = m.indexOf(':');
    return [m.slice(0, at) as ListKind, m.slice(at + 1)];
  }
}
