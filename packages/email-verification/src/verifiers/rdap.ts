import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { RefreshingCache } from '@spinajs/util';

import { DomainVerifier, UNKNOWN } from '../contracts.js';
import type { DomainVerdict } from '../contracts.js';
import type { RdapOptions } from '../options.js';
import { SafeFetch } from '../safe-fetch.js';

const DAY_MS = 86_400_000;
const BOOTSTRAP_MAX_AGE_MS = DAY_MS;
const BOOTSTRAP_RETRY_MS = 5 * 60_000;
const BOOTSTRAP_MAX_BYTES = 1024 * 1024;
const ANSWER_MAX_BYTES = 256 * 1024;

@Injectable(DomainVerifier)
export class RdapVerifier extends DomainVerifier {
  public readonly name = 'rdap';
  public readonly cacheable = true;

  @Config('emailVerification.rdap')
  protected Options: RdapOptions;

  @Autoinject(SafeFetch)
  protected Fetch: SafeFetch;

  @Logger('email-verification')
  protected Log: Log;

  /** TLD to the base URL of its RDAP server. */
  protected readonly Servers = new RefreshingCache<Map<string, string>>({
    load: () => this.loadBootstrap(),
    maxAgeMs: BOOTSTRAP_MAX_AGE_MS,
    retryAfterFailureMs: BOOTSTRAP_RETRY_MS,
    coolingDownError: () => new Error('RDAP bootstrap unavailable'),
  });

  public async verify(domain: string): Promise<DomainVerdict> {
    const base = (await this.Servers.get()).get(domain.slice(domain.lastIndexOf('.') + 1));
    if (!base) return UNKNOWN;

    for (const candidate of this.candidates(domain)) {
      const res = await this.Fetch.get(`${base}domain/${encodeURIComponent(candidate)}`, {
        timeoutMs: this.Options.requestTimeoutMs,
        maxBytes: ANSWER_MAX_BYTES,
        headers: { accept: 'application/rdap+json' },
      });
      if (res.status === 404) continue;
      if (res.status === 429) return { result: 'unknown', reason: 'rate_limited' };
      if (res.status !== 200) return UNKNOWN;
      const time = this.registrationTime(res.body);
      if (time === null) return UNKNOWN;
      return Date.now() - time < this.Options.minAgeDays * DAY_MS ? { result: 'refuse', reason: 'domain_too_new' } : { result: 'unknown', reason: 'registered' };
    }
    return UNKNOWN;
  }

  public ttlFor(verdict: DomainVerdict): number {
    switch (verdict.reason) {
      case 'domain_too_new':
        return this.Options.ttl.negative;
      case 'registered':
        return this.Options.ttl.positive;
      case 'rate_limited':
        return this.Options.rateLimitedTtlSeconds;
      default:
        return 0;
    }
  }

  protected async loadBootstrap(): Promise<Map<string, string>> {
    try {
      const res = await this.Fetch.get(this.Options.bootstrapUrl, { timeoutMs: this.Options.requestTimeoutMs, maxBytes: BOOTSTRAP_MAX_BYTES });
      if (res.status !== 200) throw new Error(`RDAP bootstrap answered ${res.status}`);
      const servers = this.parseBootstrap(res.body);
      if (servers.size === 0) throw new Error('RDAP bootstrap has no https servers');
      return servers;
    } catch (err) {
      // With a list to fall back on, RefreshingCache swallows this error.
      if (this.Servers.value) this.Log.warn({ error: (err as Error).message }, 'RDAP bootstrap refresh failed, keeping the last one: ${error}');
      throw err;
    }
  }

  protected parseBootstrap(body: string): Map<string, string> {
    const servers = new Map<string, string>();
    let parsed: { services?: [string[], string[]][] };
    try {
      parsed = JSON.parse(body) as typeof parsed;
    } catch {
      throw new Error('invalid RDAP bootstrap');
    }
    for (const [tlds, urls] of parsed.services ?? []) {
      const url = urls.find((u) => u.startsWith('https://'));
      if (!url) continue;
      const base = url.endsWith('/') ? url : `${url}/`;
      for (const tld of tlds) servers.set(tld.toLowerCase(), base);
    }
    return servers;
  }

  /** The domain, then each parent down to two labels, at most `maxLookups` names. */
  protected candidates(domain: string): string[] {
    const labels = domain.split('.');
    const out: string[] = [];
    for (let i = 0; labels.length - i >= 2 && out.length < this.Options.maxLookups; i++) out.push(labels.slice(i).join('.'));
    return out;
  }

  /** The earliest registration event in milliseconds; null when there is none or it lies in the future. */
  protected registrationTime(body: string): number | null {
    try {
      const events = (JSON.parse(body) as { events?: { eventAction?: string; eventDate?: string }[] }).events ?? [];
      const times = events.filter((e) => e.eventAction === 'registration').map((e) => Date.parse(e.eventDate ?? '')).filter((t) => !Number.isNaN(t));
      if (times.length === 0) return null;
      const earliest = Math.min(...times);
      return earliest > Date.now() ? null : earliest;
    } catch {
      return null;
    }
  }
}
