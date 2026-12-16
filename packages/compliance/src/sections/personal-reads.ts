import { Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceOptions, EvidenceSection, EvidenceWindow } from '../bundle.js';
import type { EventRef, UnreadableTrail } from './refs.js';
import { FIRST, MISSING_AUDIT, Tally, actorType, auditModule, eachPage, readFailed, refOf } from './trails.js';

export interface PersonalReadsData {
  readonly total: number;
  /** Sorted by subject type, then actor type. */
  readonly counts: readonly { readonly subjectType: string; readonly actorType: string; readonly count: number }[];
  /** The oldest events of the window across every trail, by time, then trail, then connection (the trail's own first), then seq. */
  readonly first: readonly EventRef[];
  readonly unreadable: readonly UnreadableTrail[];
}

const compare = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);
// The trail's own connection ('') before the others: a seq orders one connection only.
const byTime = (a: EventRef, b: EventRef): number => compare(a.at, b.at) || compare(a.trail, b.trail) || compare(a.connection ?? '', b.connection ?? '') || a.seq - b.seq;

/** What was accessed: the `read` events (`@AuditReads`) of the window, by subject type and actor type. */
@Injectable(EvidenceSource)
export class PersonalReadsSource extends EvidenceSource {
  public readonly id = 'personal-reads';
  public readonly missing = MISSING_AUDIT;

  public async collect(_manifest: unknown, window: EvidenceWindow, options: EvidenceOptions): Promise<EvidenceSection<PersonalReadsData> | undefined> {
    const audit = await auditModule();
    if (audit === undefined) return undefined;
    const counts = new Tally<{ subjectType: string; actorType: string }>();
    let total = 0;
    let first: EventRef[] = [];
    const unreadable = await eachPage(audit, window, options, { kinds: ['read'] }, (trail, page, connection) => {
      total += page.length;
      for (const e of page) {
        const subjectType = e.subject?.type ?? '';
        counts.add([subjectType, actorType(e.actor)], () => ({ subjectType, actorType: actorType(e.actor) }));
      }
      first = [...first, ...page.map((e) => refOf(trail, connection, e))].sort(byTime).slice(0, FIRST);
    }).catch(readFailed(this.id, options));
    return { id: this.id, title: 'What was accessed', data: { total, counts: counts.sorted(), first, unreadable }, sources: ['audit-log'] };
  }
}
