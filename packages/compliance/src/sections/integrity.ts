import { Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceOptions, EvidenceSection, EvidenceWindow } from '../bundle.js';
import { MISSING_AUDIT, auditModule } from './trails.js';

interface SeqRange {
  readonly fromSeq: number;
  readonly toSeq: number;
}

/**
 * `AuditVerifyReport` of `@spinajs/audit`, copied so that these declarations do not import the optional peer. `collect`
 * assigns each `verifyEach()` report to it, so a change in audit's report that drops or retypes a field fails the build here.
 */
interface VerifyReport {
  readonly trail: string;
  readonly connection: string;
  readonly table: string;
  readonly seals: number;
  readonly intact: number;
  readonly redacted: number;
  readonly prunedSeals: number;
  readonly tampered: (SeqRange & { readonly seq: number; readonly reason: 'payload' | 'seal' | 'count' | 'chain' }) | undefined;
  readonly unverifiable: (SeqRange & { readonly keyId: string }) | undefined;
  readonly keylessHead: boolean;
  readonly unsealed: number;
  readonly staleUnsealed: number;
  readonly head: { readonly toSeq: number; readonly hash: string } | undefined;
  readonly uncovered: readonly (SeqRange & { readonly seq: number; readonly reason: 'late' | 'pruned' })[];
  readonly unexplainedRedactions: readonly number[];
  readonly earlyPrunes: readonly SeqRange[];
}

interface Verdict {
  readonly trail: string;
  /** Set for a connection other than the trail's own that holds the trail's table; its seals are a chain of their own. */
  readonly connection?: string;
  readonly sealed: true;
  readonly verified: true;
  readonly tampered: boolean;
  /** False when verification stopped early: at a mismatch, or at a seal whose key is not configured here. */
  readonly complete: boolean;
}

export type TrailIntegrity =
  | { readonly trail: string; readonly sealed: false }
  | { readonly trail: string; readonly sealed: true; readonly verified: false; readonly reason: string }
  | Verdict
  | (Verdict & { readonly intact: number; readonly redacted: number; readonly unsealed: number; readonly keylessHead: boolean; readonly staleUnsealed: number; readonly unexplainedRedactions: number; readonly earlyPrunes: number; readonly report: VerifyReport });

/**
 * Whether the audit log is whole: `verifyEach()` of every sealed trail, run now over the whole chain of every connection
 * that holds its table, not only the window; one verdict per trail and connection. The chain spans every tenant, so with
 * scope `current` only the verdicts are published, not the counts and the report.
 */
@Injectable(EvidenceSource)
export class IntegritySource extends EvidenceSource {
  public readonly id = 'integrity';
  public readonly missing = MISSING_AUDIT;

  public async collect(_manifest: unknown, _window: EvidenceWindow, options: EvidenceOptions): Promise<EvidenceSection<readonly TrailIntegrity[]> | undefined> {
    const audit = await auditModule();
    if (audit === undefined) return undefined;
    const rows: TrailIntegrity[] = [];
    for (const name of [...audit.trailNames()].sort()) {
      // The configuration schema rejects a malformed trail at startup, so this lookup throws on a defect only.
      const trail = audit.audit().trail(name);
      if (trail.config.integrity !== 'sealed') {
        rows.push({ trail: name, sealed: false });
        continue;
      }
      let verified = 0;
      try {
        for await (const each of trail.verifyEach()) {
          const report: VerifyReport = each.report;
          const connection = each.connection;
          const verdict: Verdict = { trail: name, ...(connection === undefined ? {} : { connection }), sealed: true, verified: true, tampered: report.tampered !== undefined, complete: report.tampered === undefined && report.unverifiable === undefined };
          rows.push(
            options.scope === 'current'
              ? verdict
              : { ...verdict, intact: report.intact, redacted: report.redacted, unsealed: report.unsealed, keylessHead: report.keylessHead, staleUnsealed: report.staleUnsealed, unexplainedRedactions: report.unexplainedRedactions.length, earlyPrunes: report.earlyPrunes.length, report },
          );
          verified++;
        }
        if (verified === 0) throw new audit.AuditNotSupported(`audit: the reader of trail ${JSON.stringify(name)} verified no connection`);
      } catch (e) {
        // No reader, a reader that cannot verify, or a store that is not registered. Any failure after a verdict fails the bundle.
        if (verified > 0 || !(e instanceof audit.AuditNotSupported || e instanceof audit.AuditConfigError)) throw e;
        rows.push({ trail: name, sealed: true, verified: false, reason: e.message });
      }
    }
    return { id: this.id, title: 'Audit log integrity', data: rows, sources: ['audit-log'] };
  }
}
