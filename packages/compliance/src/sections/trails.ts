import type { AuditKind, StoredAuditEvent } from '@spinajs/audit';
import { InvalidOperation } from '@spinajs/exceptions';

import type { EvidenceOptions, EvidenceWindow } from '../bundle.js';

const importAudit = () => import('@spinajs/audit');
export type AuditModule = Awaited<ReturnType<typeof importAudit>>;

const PAGE = 1000;
/** How many events a section lists beside its counts. */
export const FIRST = 100;

export const MISSING_AUDIT = '@spinajs/audit is not installed, so there is no audit log to read';

const notFound = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'ERR_MODULE_NOT_FOUND';

/** `@spinajs/audit` is an optional peer: undefined when it is not installed. */
export function auditModule(): Promise<AuditModule | undefined> {
  return importAudit().catch((e: unknown) => {
    if (notFound(e)) return undefined;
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

export interface UnreadableTrail {
  readonly trail: string;
  readonly reason: string;
}

export interface TrailEvents {
  readonly trail: string;
  readonly events: readonly StoredAuditEvent[];
}

export interface TrailsRead {
  readonly read: readonly TrailEvents[];
  /** Trails this application cannot read (no reader, a store that is not registered): left out, not counted as empty. */
  readonly unreadable: readonly UnreadableTrail[];
}

/** Every event of the window that matches, from every configured trail, paged by seq. */
export async function readTrails(audit: AuditModule, window: EvidenceWindow, options: EvidenceOptions, filter: { readonly kinds: readonly AuditKind[]; readonly actions?: readonly string[] }): Promise<TrailsRead> {
  const read: TrailEvents[] = [];
  const unreadable: UnreadableTrail[] = [];
  for (const name of [...audit.trailNames()].sort()) {
    try {
      read.push({ trail: name, events: await allOf(audit, name, window, options, filter) });
    } catch (e) {
      if (!(e instanceof audit.AuditNotSupported || e instanceof audit.AuditConfigError)) throw e;
      unreadable.push({ trail: name, reason: e.message });
    }
  }
  return { read, unreadable };
}

async function allOf(audit: AuditModule, name: string, window: EvidenceWindow, options: EvidenceOptions, filter: { readonly kinds: readonly AuditKind[]; readonly actions?: readonly string[] }): Promise<StoredAuditEvent[]> {
  const trail = audit.audit().trail(name);
  const query = { ...filter, from: window.from, to: window.to, limit: PAGE, ...(options.scope === 'all' ? { allScopes: true as const } : {}) };
  const out: StoredAuditEvent[] = [];
  for (let seq = 0; ; ) {
    const page = await trail.since(seq, query);
    out.push(...page);
    if (page.length < PAGE) return out;
    seq = page[page.length - 1].seq;
  }
}

/** `principalKey` is `type:id` with `:` escaped in the type. */
export const actorType = (actor: string): string => (actor.includes(':') ? actor.slice(0, actor.indexOf(':')) : actor);

export function countBy<T>(items: Iterable<T>, key: (item: T) => string): Array<{ readonly key: string; readonly count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, count]) => ({ key: k, count }));
}

export interface EventRef {
  readonly trail: string;
  readonly seq: number;
  readonly at: string;
  readonly action: string;
  readonly actor: string;
  readonly subject?: { readonly type: string; readonly id: string };
  readonly outcome: string;
}

export const refOf = (trail: string, e: StoredAuditEvent): EventRef => ({ trail, seq: e.seq, at: e.at.toISOString(), action: e.action, actor: e.actor, ...(e.subject === undefined ? {} : { subject: e.subject }), outcome: e.outcome });

export const flat = (read: readonly TrailEvents[]): Array<[string, StoredAuditEvent]> => read.flatMap((t) => t.events.map((e): [string, StoredAuditEvent] => [t.trail, e]));
