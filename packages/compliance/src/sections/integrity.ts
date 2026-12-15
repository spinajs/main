import { Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceSection } from '../bundle.js';
import { MISSING_AUDIT, auditModule } from './trails.js';

export type TrailIntegrity =
  | { readonly trail: string; readonly sealed: false }
  | { readonly trail: string; readonly sealed: true; readonly verified: false; readonly reason: string }
  | { readonly trail: string; readonly sealed: true; readonly verified: true; readonly intact: number; readonly redacted: number; readonly unsealed: number; readonly tampered: boolean; readonly report: unknown };

/** Whether the audit log is whole: `verify()` of every sealed trail, run now over the whole chain, not only the window. */
@Injectable(EvidenceSource)
export class IntegritySource extends EvidenceSource {
  public readonly id = 'integrity';
  public readonly missing = MISSING_AUDIT;

  public async collect(): Promise<EvidenceSection<readonly TrailIntegrity[]> | undefined> {
    const audit = await auditModule();
    if (audit === undefined) return undefined;
    const rows: TrailIntegrity[] = [];
    for (const name of [...audit.trailNames()].sort()) {
      const trail = audit.audit().trail(name);
      if (trail.config.integrity !== 'sealed') {
        rows.push({ trail: name, sealed: false });
        continue;
      }
      try {
        const report = await trail.verify();
        rows.push({ trail: name, sealed: true, verified: true, intact: report.intact, redacted: report.redacted, unsealed: report.unsealed, tampered: report.tampered !== undefined, report });
      } catch (e) {
        if (!(e instanceof audit.AuditNotSupported)) throw e;
        rows.push({ trail: name, sealed: true, verified: false, reason: e.message });
      }
    }
    return { id: this.id, title: 'Audit log integrity', data: rows, sources: ['audit-log'] };
  }
}
