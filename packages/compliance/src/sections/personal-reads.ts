import { Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceOptions, EvidenceSection, EvidenceWindow } from '../bundle.js';
import { FIRST, MISSING_AUDIT, actorType, auditModule, flat, readFailed, readTrails, refOf } from './trails.js';
import type { EventRef, UnreadableTrail } from './trails.js';

export interface PersonalReadsData {
  readonly total: number;
  /** Sorted by subject type, then actor type. */
  readonly counts: readonly { readonly subjectType: string; readonly actorType: string; readonly count: number }[];
  /** The first events of the window, oldest first per trail. */
  readonly first: readonly EventRef[];
  readonly unreadable: readonly UnreadableTrail[];
}

/** What was accessed: the `read` events (`@AuditReads`) of the window, by subject type and actor type. */
@Injectable(EvidenceSource)
export class PersonalReadsSource extends EvidenceSource {
  public readonly id = 'personal-reads';
  public readonly missing = MISSING_AUDIT;

  public async collect(_manifest: unknown, window: EvidenceWindow, options: EvidenceOptions): Promise<EvidenceSection<PersonalReadsData> | undefined> {
    const audit = await auditModule();
    if (audit === undefined) return undefined;
    const { read, unreadable } = await readTrails(audit, window, options, { kinds: ['read'] }).catch(readFailed(this.id, options));
    const events = flat(read);
    const counts = new Map<string, { subjectType: string; actorType: string; count: number }>();
    for (const [, e] of events) {
      const subjectType = e.subject?.type ?? '';
      const key = JSON.stringify([subjectType, actorType(e.actor)]);
      const row = counts.get(key) ?? { subjectType, actorType: actorType(e.actor), count: 0 };
      row.count += 1;
      counts.set(key, row);
    }
    const sorted = [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, row]) => row);
    return { id: this.id, title: 'What was accessed', data: { total: events.length, counts: sorted, first: events.slice(0, FIRST).map(([trail, e]) => refOf(trail, e)), unreadable }, sources: ['audit-log'] };
  }
}
