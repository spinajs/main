import { AsyncLocalStorage } from 'node:async_hooks';
import { AuditNotSupported, AuditStore, AuditWriteFailed, trailConfig } from '@spinajs/audit';
import type { AuditEvent, AuditFilter, AuditPage, AuditVerification, AuditVerifyReport, StoredAuditEvent, TrailConfig } from '@spinajs/audit';
import { MemoryAuditReader, MemoryAuditStore } from '@spinajs/audit/testing';
import { DecisionLogReader } from '@spinajs/authz';
import type { DecisionLogQuery, DecisionLogSummary, DecisionRecord } from '@spinajs/authz';
import { DI, Injectable } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Runs `fn` in the store shape `@spinajs/tenancy` keeps. */
export function inTenant<T>(id: string, fn: () => Promise<T>): Promise<T> {
  return DI.resolve(AsyncLocalStorage).run({ Tenant: { kind: 'tenant', tenant: { id } } }, fn);
}

function currentTenant(): string | undefined {
  const store: unknown = DI.resolve(AsyncLocalStorage).getStore();
  const scope = isRecord(store) ? store.Tenant : undefined;
  const tenant = isRecord(scope) && scope.kind === 'tenant' ? scope.tenant : undefined;
  return isRecord(tenant) && typeof tenant.id === 'string' ? tenant.id : undefined;
}

/** What `@spinajs/tenancy-orm` does to a marked statement: confines it to the tenant, or refuses a read of every tenant. */
function confined<T>(rows: readonly T[], tenantOf: (row: T) => string | undefined, allScopes: true | undefined, builtBy: string): T[] {
  const tenant = currentTenant();
  if (tenant === undefined) return [...rows];
  if (allScopes) throw new NotSupported(`tenancy-orm: ${builtBy} reads or changes the rows of every tenant, which a tenant scope cannot confine; run it outside the tenant scope, or inside runAcrossTenants(reason)`);
  return rows.filter((r) => tenantOf(r) === tenant);
}

export const REPORT: AuditVerifyReport = { trail: 'sealed', connection: 'default', table: 'audit_sealed', seals: 2, intact: 7, redacted: 1, prunedSeals: 0, tampered: undefined, unverifiable: undefined, keylessHead: false, unsealed: 3, staleUnsealed: 0, head: { toSeq: 8, hash: 'h' }, uncovered: [], unexplainedRedactions: [], earlyPrunes: [] };

/** Trail `spread` on its second connection: a row there was edited. */
export const SPREAD_ORDERS: AuditVerifyReport = { ...REPORT, trail: 'spread', connection: 'orders', intact: 1, tampered: { seq: 2, reason: 'payload', fromSeq: 1, toSeq: 4 } };

/** Verify reports by trail name; any other sealed trail verifies as `REPORT`. */
export const REPORTS: Record<string, AuditVerifyReport> = {
  stopped: { ...REPORT, trail: 'stopped', table: 'audit_stopped', unverifiable: { keyId: 'k2', fromSeq: 9, toSeq: 12 }, staleUnsealed: 2, unexplainedRedactions: [5], earlyPrunes: [{ fromSeq: 1, toSeq: 4 }] },
};

/** The other connection that holds every trail's table; `seedOn` writes there. */
export const ELSEWHERE = 'orders';
const onElsewhere = (trail: string): string => `${trail}@${ELSEWHERE}`;

class ScopedReader extends MemoryAuditReader {
  override async list(trail: TrailConfig, filter: AuditFilter): Promise<readonly StoredAuditEvent[]> {
    const all = await super.list(trail, { ...filter, limit: Number.MAX_SAFE_INTEGER });
    return confined(all, (e) => e.tenant, filter.allScopes, `audit trail "${trail.name}"`).slice(0, filter.limit);
  }

  // Walks the trail's own connection, then ELSEWHERE, as a table reader walks every connection that holds the table.
  override async *listEach(trail: TrailConfig, filter: AuditFilter): AsyncGenerator<AuditPage> {
    yield* super.listEach(trail, filter);
    if (filter.source === undefined) yield* super.listEach({ ...trail, name: onElsewhere(trail.name) }, { ...filter, source: ELSEWHERE });
  }

  verify(trail: TrailConfig): Promise<AuditVerifyReport> {
    return Promise.resolve(REPORTS[trail.name] ?? REPORT);
  }

  /** Trail `spread` also holds its table on connection `orders`, where a row was tampered with; `walled` fails before its first verdict, `cut` after it, `hollow` verifies no connection. */
  override async *verifyEach(trail: TrailConfig): AsyncGenerator<AuditVerification> {
    if (trail.name === 'hollow') return;
    if (trail.name === 'walled') throw new AuditWriteFailed('audit: a verification on trail "walled" could not look for table audit_walled on connection "orders", so nothing was verified: catalog refused');
    yield { connection: undefined, report: await this.verify(trail) };
    if (trail.name === 'spread') yield { connection: 'orders', report: SPREAD_ORDERS };
    if (trail.name === 'cut') throw new AuditNotSupported('audit: connection orders cannot be verified');
  }
}

/** The memory store with tenant confinement and a verifying reader; shares `MemoryAuditStore`'s events. */
@Injectable(AuditStore)
export class ScopedAuditStore extends MemoryAuditStore {
  override reader(): Promise<ScopedReader> {
    return Promise.resolve(new ScopedReader());
  }
}

let seq = 0;
export function event(over: Partial<AuditEvent> & Pick<AuditEvent, 'kind' | 'action'>): AuditEvent {
  return { id: `e-${++seq}`, at: new Date('2026-11-15T10:00:00Z'), outcome: 'ok', actor: 'user:1', data: {}, ...over };
}

export async function seed(trail: string, events: readonly AuditEvent[]): Promise<void> {
  await new ScopedAuditStore().append({ trail: trailConfig(trail), events });
}

/** Events a transaction wrote to the trail's table on ELSEWHERE. */
export async function seedElsewhere(trail: string, events: readonly AuditEvent[]): Promise<void> {
  await new ScopedAuditStore().append({ trail: { ...trailConfig(trail), name: onElsewhere(trail) }, events });
}

export interface TenantRecord {
  readonly tenant?: string;
  readonly record: DecisionRecord;
}

export function decision(over: Partial<DecisionRecord> & Pick<DecisionRecord, 'id' | 'allowed' | 'permission'>): DecisionRecord {
  return { at: '2026-11-15T10:00:00.000Z', domain: 'default', principal: 'user:1', resource: { type: 'invoice', id: '7' }, cached: false, policyHash: 'p', modelVersions: {}, inputsHash: 'i', ...over };
}

export class MemoryDecisionLog extends DecisionLogReader {
  public static records: TenantRecord[] = [];

  private within(range: { readonly from: Date; readonly to: Date; readonly allScopes?: true }): DecisionRecord[] {
    const records = confined(MemoryDecisionLog.records, (r) => r.tenant, range.allScopes, 'DecisionLogReader').map((r) => r.record);
    return records.filter((r) => Date.parse(r.at) >= range.from.getTime() && Date.parse(r.at) <= range.to.getTime());
  }

  list(query: DecisionLogQuery): Promise<readonly DecisionRecord[]> {
    return Promise.resolve(this.within(query).filter((r) => query.allowed === undefined || r.allowed === query.allowed).slice(0, query.limit));
  }

  summary(range: { readonly from: Date; readonly to: Date; readonly allScopes?: true }): Promise<DecisionLogSummary> {
    const records = this.within(range);
    const byPermission: Record<string, { allowed: number; denied: number }> = {};
    for (const r of records) {
      const row = (byPermission[r.permission] ??= { allowed: 0, denied: 0 });
      if (r.allowed) row.allowed += 1;
      else row.denied += 1;
    }
    return Promise.resolve({ total: records.length, denied: records.filter((r) => !r.allowed).length, byPermission });
  }
}
