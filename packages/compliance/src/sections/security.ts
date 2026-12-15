import { Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceOptions, EvidenceSection, EvidenceWindow } from '../bundle.js';
import type { UnreadableTrail } from './refs.js';
import { MISSING_AUDIT, Tally, auditModule, eachPage, readFailed } from './trails.js';

export interface SecurityData {
  readonly total: number;
  /** Sorted by action, then outcome. */
  readonly counts: readonly { readonly action: string; readonly outcome: string; readonly count: number }[];
  readonly unreadable: readonly UnreadableTrail[];
}

/** Sign-ins, failures, lockouts and the other `security` events of the window, by action and outcome. */
@Injectable(EvidenceSource)
export class SecuritySource extends EvidenceSource {
  public readonly id = 'security';
  public readonly missing = MISSING_AUDIT;

  public async collect(_manifest: unknown, window: EvidenceWindow, options: EvidenceOptions): Promise<EvidenceSection<SecurityData> | undefined> {
    const audit = await auditModule();
    if (audit === undefined) return undefined;
    const counts = new Tally<{ action: string; outcome: string }>();
    let total = 0;
    const unreadable = await eachPage(audit, window, options, { kinds: ['security'] }, (_trail, page) => {
      total += page.length;
      for (const e of page) counts.add([e.action, e.outcome], () => ({ action: e.action, outcome: e.outcome }));
    }).catch(readFailed(this.id, options));
    return { id: this.id, title: 'Security events', data: { total, counts: counts.sorted(), unreadable }, sources: ['audit-log'] };
  }
}
