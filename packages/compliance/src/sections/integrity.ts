import type { AuditVerifyReport } from '@spinajs/audit';
import { Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceOptions, EvidenceSection, EvidenceWindow } from '../bundle.js';
import { MISSING_AUDIT, auditModule } from './trails.js';

interface Verdict {
  readonly trail: string;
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
  | (Verdict & { readonly intact: number; readonly redacted: number; readonly unsealed: number; readonly keylessHead: boolean; readonly staleUnsealed: number; readonly unexplainedRedactions: number; readonly earlyPrunes: number; readonly report: AuditVerifyReport });

/**
 * Whether the audit log is whole: `verify()` of every sealed trail, run now over the whole chain, not only the window.
 * The chain spans every tenant, so with scope `current` only the verdicts are published, not the counts and the report.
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
      try {
        const report = await trail.verify();
        const verdict: Verdict = { trail: name, sealed: true, verified: true, tampered: report.tampered !== undefined, complete: report.tampered === undefined && report.unverifiable === undefined };
        rows.push(
          options.scope === 'current'
            ? verdict
            : { ...verdict, intact: report.intact, redacted: report.redacted, unsealed: report.unsealed, keylessHead: report.keylessHead, staleUnsealed: report.staleUnsealed, unexplainedRedactions: report.unexplainedRedactions.length, earlyPrunes: report.earlyPrunes.length, report },
        );
      } catch (e) {
        // No reader, a reader that cannot verify, or a store that is not registered.
        if (!(e instanceof audit.AuditNotSupported || e instanceof audit.AuditConfigError)) throw e;
        rows.push({ trail: name, sealed: true, verified: false, reason: e.message });
      }
    }
    return { id: this.id, title: 'Audit log integrity', data: rows, sources: ['audit-log'] };
  }
}
