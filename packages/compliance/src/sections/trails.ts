import type { AuditKind, AuditPage, StoredAuditEvent } from '@spinajs/audit';
import { InvalidOperation } from '@spinajs/exceptions';

import type { EvidenceOptions, EvidenceWindow } from '../bundle.js';
import type { EventRef, UnreadableTrail } from './refs.js';

const AUDIT = '@spinajs/audit';
const importAudit = () => import('@spinajs/audit');
export type AuditModule = Awaited<ReturnType<typeof importAudit>>;

const PAGE = 1000;
/** How many events a section lists beside its counts. */
export const FIRST = 100;

export const MISSING_AUDIT = '@spinajs/audit is not installed, so there is no audit log to read';

/** True only when `@spinajs/audit` itself is missing; a module missing inside an installed audit is a broken install. */
export function notInstalled(e: unknown): boolean {
  if (!(e instanceof Error) || !('code' in e) || e.code !== 'ERR_MODULE_NOT_FOUND') return false;
  return e.message.split('\n')[0].includes(`'${AUDIT}'`);
}

/** `@spinajs/audit` is an optional peer: undefined when it is not installed. */
export function auditModule(): Promise<AuditModule | undefined> {
  return importAudit().catch((e: unknown) => {
    if (notInstalled(e)) return undefined;
    throw e;
  });
}

/**
 * A log read that failed. With scope `all` the likely cause is a tenant scope refusing `allScopes`, so the message says how
 * to collect instead.
 */
export function readFailed(section: string, options: EvidenceOptions): (e: unknown) => never {
  return (e) => {
    const reason = e instanceof Error ? e.message : String(e);
    const hint = options.scope === 'all' ? "; inside a tenant scope, collect one tenant's evidence with scope 'current' (--tenant <id>), or every tenant's outside it (--all-tenants <reason>)" : '';
    throw new InvalidOperation(`compliance: section ${section} could not read its log: ${reason}${hint}`, e);
  };
}

export interface TrailFilter {
  readonly kinds: readonly AuditKind[];
  readonly actions?: readonly string[];
}

/**
 * Hands every page of the window's matching events to `visit`, trail by trail in name order, so a section keeps counters
 * and not the events. Each trail is read on every connection that holds its table (`sinceEach`); `connection` is
 * undefined for the trail's own. Returns the trails this application cannot read (no reader, a store that is not registered).
 */
export async function eachPage(audit: AuditModule, window: EvidenceWindow, options: EvidenceOptions, filter: TrailFilter, visit: (trail: string, page: readonly StoredAuditEvent[], connection: string | undefined) => void): Promise<UnreadableTrail[]> {
  const query = { ...filter, from: window.from, to: window.to, limit: PAGE, ...(options.scope === 'all' ? { allScopes: true as const } : {}) };
  const unreadable: UnreadableTrail[] = [];
  for (const name of [...audit.trailNames()].sort()) {
    let pages: AsyncGenerator<AuditPage>;
    let next: IteratorResult<AuditPage>;
    try {
      pages = audit.audit().trail(name).sinceEach(0, query);
      next = await pages.next();
    } catch (e) {
      // A trail without a reader fails its first read; a failure after that is a real read error.
      if (e instanceof audit.AuditNotSupported || e instanceof audit.AuditConfigError) {
        unreadable.push({ trail: name, reason: e.message });
        continue;
      }
      throw e;
    }
    for (; next.done !== true; next = await pages.next()) visit(name, next.value.events, next.value.connection);
  }
  return unreadable;
}

/** `principalKey` is `type:id` with `:` escaped in the type. */
export const actorType = (actor: string): string => (actor.includes(':') ? actor.slice(0, actor.indexOf(':')) : actor);

export const refOf = (trail: string, connection: string | undefined, e: StoredAuditEvent): EventRef => ({ trail, ...(connection === undefined ? {} : { connection }), seq: e.seq, at: e.at.toISOString(), action: e.action, actor: e.actor, ...(e.subject === undefined ? {} : { subject: e.subject }), outcome: e.outcome });

type Placed = Pick<EventRef, 'at' | 'trail' | 'connection' | 'seq'>;
const compare = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);
// The trail's own connection ('') before the others: a seq orders one connection only.
export const byTime = (a: Placed, b: Placed): number => compare(a.at, b.at) || compare(a.trail, b.trail) || compare(a.connection ?? '', b.connection ?? '') || a.seq - b.seq;

/** Counts rows under a composite key, sorted by that key. */
export class Tally<T extends object> {
  private readonly rows = new Map<string, T & { count: number }>();

  public add(key: readonly string[], row: () => T): void {
    const k = JSON.stringify(key);
    const found = this.rows.get(k) ?? { ...row(), count: 0 };
    found.count += 1;
    this.rows.set(k, found);
  }

  public sorted(): Array<T & { count: number }> {
    return [...this.rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, row]) => row);
  }
}
