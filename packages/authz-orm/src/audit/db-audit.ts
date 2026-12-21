import { DecisionAudit, SYSTEM, engineLog, resourceKey, runWithPrincipal, thrownError } from '@spinajs/authz';
import type { AuthzLog } from '@spinajs/authz';
import { Autoinject, Singleton } from '@spinajs/di';
import { Orm, modelDriver } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { AUDIT_TABLE, AuthzAuditEntry } from './model.js';

type AuditRecord = Parameters<DecisionAudit['record']>[0];

// A value longer than its column fails the whole insert on some databases, and the row would be lost.
const fit = (s: string, max: number): string => {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join('');
};

const optional = (v: unknown, max: number): string | null => (v === undefined || v === null ? null : fit(String(v), max));

/**
 * Writes one `authz_audit` row per record (migration `AuthzAudit_2026_10_01_00_00_00`) through the
 * `AuthzAuditEntry` model, on the connection named `authz-audit`. Not registered by importing it:
 * the app registers it as the `DecisionAudit` (README, "Database audit"). A failed write is logged
 * and the record dropped; `record` never rejects, so auditing never fails a check.
 *
 * Only an `admin` record joins a transaction open where it is recorded: it goes away with the change it records. Every
 * other record is about an access attempt, which a rollback does not undo, and is written outside that transaction.
 */
@Singleton()
export class DbDecisionAudit extends DecisionAudit {
  /** Never read: injecting it resolves the Orm, which binds `AuthzAuditEntry`, before the first record. */
  @Autoinject(Orm)
  protected Orm: Orm;

  private log: Pick<AuthzLog, 'error' | 'warn'> | undefined;

  /** `log` is for tests; DI constructs the class without arguments. */
  constructor(log?: Pick<AuthzLog, 'error' | 'warn'>) {
    super();
    this.log = log;
  }

  record(e: AuditRecord): Promise<void> {
    const written = this.write(e).catch((err: unknown) => this.logger().error({ error: thrownError(err), entryKind: e?.kind, table: AUDIT_TABLE }, 'authz audit: writing a ${entryKind} entry to ${table} failed, the entry is dropped'));
    // There the write waits for the end of the caller's transaction, which a caller awaiting it inside would never reach.
    return waitsForCaller(e) ? Promise.resolve() : written;
  }

  private logger(): Pick<AuthzLog, 'error' | 'warn'> {
    return (this.log ??= engineLog('authz-audit'));
  }

  private async write(e: AuditRecord): Promise<void> {
    const entry = new AuthzAuditEntry({
      at: DateTime.utc(),
      kind: fit(String(e.kind), 16),
      principal: fit(resourceKey({ type: e.principal.type, id: e.principal.id }), 100),
      ...(e.subject ? { subject: fit(resourceKey({ type: e.subject.type, id: e.subject.id }), 100) } : {}),
      permission: optional(e.permission, 160),
      resource: e.resource === undefined || e.resource === null ? null : fit(resourceKey(e.resource), 255),
      reason: optional(e.reason, 255),
      trace: this.traceOf(e),
    });
    // As SYSTEM: an app that scopes the audit model must not scope (or audit) the audit's own write.
    const insert = () => runWithPrincipal(SYSTEM, () => entry.insert());
    await (e.kind === 'admin' ? insert() : modelDriver(AuthzAuditEntry).Transactions.outsideTransaction(insert));
  }

  // An admin record has no trace; its command (secrets already removed by AuthzAdmin) goes there.
  private traceOf(e: AuditRecord): string | null {
    const value = e.trace ?? (e.kind === 'admin' ? e.command : undefined);
    if (value === undefined) return null;
    try {
      return JSON.stringify(value) ?? null;
    } catch (err) {
      this.logger().warn({ error: thrownError(err), entryKind: e.kind }, 'authz audit: the trace of a ${entryKind} entry is not JSON, stored without it');
      return null;
    }
  }
}

/** Written outside a transaction open on a connection that serves one transaction at a time. Never throws. */
function waitsForCaller(e: AuditRecord): boolean {
  try {
    const driver = modelDriver(AuthzAuditEntry);
    return e.kind !== 'admin' && driver.supportedFeatures().concurrentTransactions === false && driver.Transactions.Current !== undefined;
  } catch {
    return false;
  }
}
