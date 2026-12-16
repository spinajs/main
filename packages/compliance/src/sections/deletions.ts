import type { StoredAuditEvent } from '@spinajs/audit';
import { Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceOptions, EvidenceSection, EvidenceWindow } from '../bundle.js';
import type { EventRef, UnreadableTrail } from './refs.js';
import { MISSING_AUDIT, Tally, auditModule, byTime, eachPage, readFailed, refOf } from './trails.js';

/** gv-10's record of a data-subject erasure: a custom action of its own, so `forgetDataSubject` never blanks it. */
const PRIVACY_ERASURE = 'privacy.erasure';
const DATA_SUBJECT = 'data_subject';

/** An erasure record without the erased subject's id: the bundle leaves the system, so it names no person. */
export type ErasureRef = Omit<EventRef, 'subject'> & {
  readonly subjectType?: string;
  /** How many events the erasure blanked, when the record says. */
  readonly redacted?: number;
};

export interface DeletionsData {
  /** `data` events with `action: 'delete'`, per subject type. */
  readonly deletes: readonly { readonly subjectType: string; readonly count: number }[];
  /** `AuditTrail.forget` records of one subject (a row, a user). */
  readonly subjectErasures: readonly ErasureRef[];
  /** `AuditTrail.forget` records of a data subject (`subject.type === 'data_subject'`). */
  readonly dataSubjectErasures: readonly ErasureRef[];
  /** `privacy.erasure` records of `@spinajs/privacy`'s erase(). */
  readonly privacyErasures: readonly ErasureRef[];
  readonly unreadable: readonly UnreadableTrail[];
}

const erasureOf = (trail: string, connection: string | undefined, e: StoredAuditEvent): ErasureRef => {
  const { subject, ...ref } = refOf(trail, connection, e);
  return { ...ref, ...(subject === undefined ? {} : { subjectType: subject.type }), ...(typeof e.data.redacted === 'number' ? { redacted: e.data.redacted } : {}) };
};

/** What was deleted when: row deletes and every erasure record of the window, with its time and actor. */
@Injectable(EvidenceSource)
export class DeletionsSource extends EvidenceSource {
  public readonly id = 'deletions';
  public readonly missing = MISSING_AUDIT;

  public async collect(_manifest: unknown, window: EvidenceWindow, options: EvidenceOptions): Promise<EvidenceSection<DeletionsData> | undefined> {
    const audit = await auditModule();
    if (audit === undefined) return undefined;
    const fail = readFailed(this.id, options);
    const deletes = new Tally<{ subjectType: string }>();
    const unreadableDeletes = await eachPage(audit, window, options, { kinds: ['data'], actions: ['delete'] }, (_trail, page) => {
      for (const e of page) deletes.add([e.subject?.type ?? ''], () => ({ subjectType: e.subject?.type ?? '' }));
    }).catch(fail);
    // Erasure records are few, and the plan asks for every one of them.
    const subjectErasures: ErasureRef[] = [];
    const dataSubjectErasures: ErasureRef[] = [];
    const privacyErasures: ErasureRef[] = [];
    const unreadableErasures = await eachPage(audit, window, options, { kinds: ['custom'], actions: [audit.ERASURE.action, PRIVACY_ERASURE] }, (trail, page, connection) => {
      for (const e of page) {
        if (e.action === PRIVACY_ERASURE) privacyErasures.push(erasureOf(trail, connection, e));
        else if (audit.isErasureRecord(e)) (e.subject?.type === DATA_SUBJECT ? dataSubjectErasures : subjectErasures).push(erasureOf(trail, connection, e));
      }
    }).catch(fail);
    const unreadable = new Map([...unreadableDeletes, ...unreadableErasures].map((u) => [u.trail, u]));
    const data: DeletionsData = { deletes: deletes.sorted(), subjectErasures: subjectErasures.sort(byTime), dataSubjectErasures: dataSubjectErasures.sort(byTime), privacyErasures: privacyErasures.sort(byTime), unreadable: [...unreadable.values()].sort((a, b) => (a.trail < b.trail ? -1 : 1)) };
    return { id: this.id, title: 'What was deleted when', data, sources: ['audit-log'] };
  }
}
