import { AuditNotSupported, audit, trailNames } from '@spinajs/audit';
import type { AuditTrail } from '@spinajs/audit';
import { Config } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { PrivacyListener } from '../listener.js';
import type { AuditErasureOutcome, ErasureReport, PrivacyEvent, PrivacyListenerResult } from '../listener.js';

// Not the reserved ERASURE pair of @spinajs/audit, and recorded without a dataSubject, so a later forgetDataSubject of
// the same person does not blank the evidence of this erasure.
const ERASURE_ACTION = 'privacy.erasure';
const EXPORT_ACTION = 'privacy.export';

/** A nullified row is another person's row that only pointed at a deleted one: its events are not this subject's. */
const OWN_ROWS: ReadonlySet<string> = new Set(['blank', 'delete', 'outward']);

type Reason = { readonly trail: string; readonly reason: string };

interface Erasable {
  readonly trail: AuditTrail;
  /** False when the trail masks or omits dataSubject: only its events keyed by an erased row can be found. */
  readonly byDataSubject: boolean;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function failed(trail: string, what: string, err: unknown): InvalidOperation {
  return new InvalidOperation(`privacy: audit trail '${trail}' ${what}: ${messageOf(err)}`, err);
}

/** The keys of the rows an erasure wrote, by table: the subject type the history trail names a row with. */
function keysByTable(report: ErasureReport): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const step of report.steps) {
    if (!OWN_ROWS.has(step.action) || !step.committed || !step.keys || step.keys.length === 0) continue;
    const known = out.get(step.table) ?? new Set<string>();
    for (const key of step.keys) known.add(key);
    out.set(step.table, known);
  }
  return new Map([...out].map(([table, keys]) => [table, [...keys]]));
}

/**
 * Required and erasesAudit: its failure fails erase(), forgetAudit() and applyRetention(). Acts on every trail of
 * trailNames() but `privacy.audit.keep`, in the async context of the call, so every forget stays in the caller's tenant.
 */
@Injectable(PrivacyListener)
export class PrivacyAuditRecorder extends PrivacyListener {
  public override readonly required = true;
  public override readonly erasesAudit = true;

  @Config('privacy.audit.keep', { defaultValue: [] })
  protected keep: readonly string[];

  /** A table trail forgets on every connection that holds its table, which only a statement can tell: so every connection. */
  public override writesOn(): Iterable<OrmDriver> {
    return new Set(DI.get(Orm)?.Connections.values() ?? []);
  }

  public async on(event: PrivacyEvent): Promise<PrivacyListenerResult> {
    if (event.type === 'exported') {
      await audit().record({ kind: 'custom', action: EXPORT_ACTION, subject: { type: 'data_subject', id: event.subject }, data: { rows: event.rows } }, { mode: 'confirmed' });
      return;
    }
    if (event.type === 'retained') {
      const { outcome } = await this.forget(undefined, new Map([[event.table, [...event.keys]]]));
      return { audit: outcome };
    }
    // The committed part of a failed erasure: the person's rows remain, so only the rows written are forgotten.
    const { outcome, redacted } = await this.forget(event.subjectErased ? event.subject : undefined, keysByTable(event.report));
    const data = { redacted, subjectErased: event.subjectErased, partial: outcome.partial.map((p) => p.trail), notErasable: outcome.notErasable.map((n) => n.trail) };
    await audit().record({ kind: 'custom', action: ERASURE_ACTION, subject: { type: 'data_subject', id: event.subject }, data }, { onFailure: 'reject' });
    return { audit: outcome };
  }

  /**
   * Decides which trails can be erased before forgetting on any: only a store without a reader (the built-in `security`
   * trail on LogAuditStore) is not erasable. Any other error, from the probe or a forget, fails the listener.
   */
  protected async erasable(): Promise<{ readonly trails: readonly Erasable[]; readonly notErasable: readonly Reason[] }> {
    const trails: Erasable[] = [];
    const notErasable: Reason[] = [];
    for (const name of trailNames().filter((n) => !this.keep.includes(n))) {
      const trail = audit().trail(name);
      try {
        await trail.since(0, { limit: 1 });
      } catch (err) {
        if (!(err instanceof AuditNotSupported)) throw failed(name, 'cannot be read', err);
        notErasable.push({ trail: name, reason: err.message });
        continue;
      }
      const { mask, omit } = trail.config;
      trails.push({ trail, byDataSubject: !mask.includes('dataSubject') && !omit.includes('dataSubject') });
    }
    return { trails, notErasable };
  }

  /** `dataSubject` undefined: forget the rows only (retention). */
  protected async forget(dataSubject: string | undefined, rows: ReadonlyMap<string, readonly string[]>): Promise<{ readonly outcome: AuditErasureOutcome; readonly redacted: Record<string, number> }> {
    const { trails, notErasable } = await this.erasable();
    const erased: string[] = [];
    const partial: Reason[] = [];
    const redacted = new Map<string, number>();
    for (const { trail, byDataSubject } of trails) {
      const name = trail.config.name;
      let count = 0;
      try {
        if (dataSubject !== undefined && byDataSubject) count += await trail.forgetDataSubject(dataSubject);
        for (const [table, keys] of rows) if (keys.length > 0) count += await trail.forgetSubjects(table, keys);
      } catch (err) {
        throw failed(name, 'could not be erased', err);
      }
      if (dataSubject !== undefined && !byDataSubject) partial.push({ trail: name, reason: 'the trail masks or omits dataSubject; only the events of erased rows were forgotten' });
      erased.push(name);
      redacted.set(name, count);
    }
    return { outcome: { erased, partial, notErasable }, redacted: Object.fromEntries(redacted) };
  }
}
