import type { StoredAuditEvent } from '@spinajs/audit';
import { Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceOptions, EvidenceSection, EvidenceWindow } from '../bundle.js';
import { MISSING_AUDIT, auditModule, countBy, flat, readFailed, readTrails, refOf } from './trails.js';
import type { EventRef, UnreadableTrail } from './trails.js';

/** gv-10's record of a data-subject erasure: a custom action of its own, so `forgetDataSubject` never blanks it. */
const PRIVACY_ERASURE = 'privacy.erasure';
const DATA_SUBJECT = 'data_subject';

export interface ErasureRef extends EventRef {
  /** How many events the erasure blanked, when the record says. */
  readonly redacted?: number;
}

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

const erasureOf = (trail: string, e: StoredAuditEvent): ErasureRef => ({ ...refOf(trail, e), ...(typeof e.data.redacted === 'number' ? { redacted: e.data.redacted } : {}) });

/** What was deleted when: row deletes and every erasure record of the window, with its time and actor. */
@Injectable(EvidenceSource)
export class DeletionsSource extends EvidenceSource {
  public readonly id = 'deletions';
  public readonly missing = MISSING_AUDIT;

  public async collect(_manifest: unknown, window: EvidenceWindow, options: EvidenceOptions): Promise<EvidenceSection<DeletionsData> | undefined> {
    const audit = await auditModule();
    if (audit === undefined) return undefined;
    const fail = readFailed(this.id, options);
    const deletes = await readTrails(audit, window, options, { kinds: ['data'], actions: ['delete'] }).catch(fail);
    const erasures = await readTrails(audit, window, options, { kinds: ['custom'], actions: [audit.ERASURE.action, PRIVACY_ERASURE] }).catch(fail);
    const records = flat(erasures.read);
    const forgets = records.filter(([, e]) => audit.isErasureRecord(e));
    const data: DeletionsData = {
      deletes: countBy(flat(deletes.read), ([, e]) => e.subject?.type ?? '').map(({ key, count }) => ({ subjectType: key, count })),
      subjectErasures: forgets.filter(([, e]) => e.subject?.type !== DATA_SUBJECT).map(([t, e]) => erasureOf(t, e)),
      dataSubjectErasures: forgets.filter(([, e]) => e.subject?.type === DATA_SUBJECT).map(([t, e]) => erasureOf(t, e)),
      privacyErasures: records.filter(([, e]) => e.action === PRIVACY_ERASURE).map(([t, e]) => erasureOf(t, e)),
      unreadable: deletes.unreadable,
    };
    return { id: this.id, title: 'What was deleted when', data, sources: ['audit-log'] };
  }
}
