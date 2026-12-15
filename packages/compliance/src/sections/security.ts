import { Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceOptions, EvidenceSection, EvidenceWindow } from '../bundle.js';
import { MISSING_AUDIT, auditModule, flat, readFailed, readTrails } from './trails.js';
import type { UnreadableTrail } from './trails.js';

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
    const { read, unreadable } = await readTrails(audit, window, options, { kinds: ['security'] }).catch(readFailed(this.id, options));
    const events = flat(read);
    const counts = new Map<string, { action: string; outcome: string; count: number }>();
    for (const [, e] of events) {
      const key = JSON.stringify([e.action, e.outcome]);
      const row = counts.get(key) ?? { action: e.action, outcome: e.outcome, count: 0 };
      row.count += 1;
      counts.set(key, row);
    }
    const sorted = [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, row]) => row);
    return { id: this.id, title: 'Security events', data: { total: events.length, counts: sorted, unreadable }, sources: ['audit-log'] };
  }
}
