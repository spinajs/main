import { DI } from '@spinajs/di';
import type { Log } from '@spinajs/log-common';
import type { OrmDriver } from '@spinajs/orm';

import type { StepAction } from './plan.js';
import type { ErasureScope } from './scope.js';

export interface ErasureStepReport {
  readonly model: string;
  readonly table: string;
  readonly action: StepAction | 'nullify' | 'outward' | 'shared';
  readonly rows: number;
  readonly connection: string | undefined;
  readonly committed: boolean;
  /** `captureKeyText(pk)` of the rows the step wrote: the text history stores as subject_id. Left out of CLI output. */
  readonly keys?: readonly string[];
}

export interface AuditErasureOutcome {
  readonly erased: readonly string[];
  /** Erased per row only (the trail masks or omits dataSubject). */
  readonly partial: readonly { readonly trail: string; readonly reason: string }[];
  /** Not erasable (the store has no reader): left as they are. */
  readonly notErasable: readonly { readonly trail: string; readonly reason: string }[];
}

export interface ErasureReport {
  readonly subject: string;
  readonly dryRun: boolean;
  /** The tenant scope the erasure ran in, from PersonalDataScope. */
  readonly scope: ErasureScope;
  readonly steps: readonly ErasureStepReport[];
  /** Filled from the listeners that erase audit payloads. */
  readonly audit?: AuditErasureOutcome;
  /** The per-tenant route: each visited tenant's part, run inside that tenant; `steps` then holds the global part. */
  readonly tenants?: Readonly<Record<string, ErasureReport>>;
  /** The per-tenant route: the tenants it did not visit, with their state. */
  readonly notVisited?: readonly TenantNotVisited[];
  /** A tenant part that failed with something other than ErasureFailed: the error's text. */
  readonly error?: string;
}

export interface TenantNotVisited {
  readonly tenant: string;
  readonly state: string;
}

export type PrivacyEvent =
  | { readonly type: 'exported'; readonly subject: string; readonly rows: number }
  | {
      readonly type: 'erased';
      readonly subject: string;
      readonly report: ErasureReport;
      /** False for the committed part of a failed erasure that has not reached the subject: the person's rows remain. */
      readonly subjectErased: boolean;
    }
  | { readonly type: 'retained'; readonly model: string; readonly table: string; readonly keys: readonly string[] };

export type PrivacyListenerResult = void | { readonly audit?: AuditErasureOutcome };

/**
 * Told in the async context of the call that raised the event (so a recorder stays in the caller's tenant).
 * `erased` and `retained` are awaited; the error of a listener with `required = true` fails the call (`ErasureFailed`
 * with the report and `audit: [{ listener, error }]`), any other listener's error is logged. `exported` is told after
 * the fact and only logged. `erasesAudit = true` declares that the listener erases audit and history payloads; only
 * such a listener, also `required`, lifts the history refusal of erasure.
 */
export abstract class PrivacyListener {
  public readonly required?: boolean;
  public readonly erasesAudit?: boolean;
  /**
   * The connections the listener writes on when told `erased`. erase() refuses a transaction of the caller open on any
   * of them, as on the connections it writes itself: the listener's writes would join it, and a rollback would undo
   * what the report claims.
   */
  public writesOn?(): Iterable<OrmDriver>;
  public abstract on(event: PrivacyEvent): Promise<PrivacyListenerResult>;
}

export interface ListenerFailure {
  readonly listener: string;
  readonly error: string;
}

export interface ListenersOutcome {
  /** The errors of required listeners; the others are only logged. */
  readonly failures: readonly ListenerFailure[];
  readonly audit?: AuditErasureOutcome;
}

const errorOf = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

function merged(a: AuditErasureOutcome | undefined, b: AuditErasureOutcome): AuditErasureOutcome {
  if (!a) return b;
  return { erased: [...a.erased, ...b.erased], partial: [...a.partial, ...b.partial], notErasable: [...a.notErasable, ...b.notErasable] };
}

/** The connections the listeners write on when told `erased` (`PrivacyListener.writesOn`). */
export async function listenerConnections(): Promise<OrmDriver[]> {
  const listeners: PrivacyListener[] = (await DI.resolve(Array.ofType(PrivacyListener))) ?? [];
  return listeners.flatMap((l) => [...(l.writesOn?.() ?? [])]);
}

/** Never rejects. Listeners are resolved on every event and told one after another, in registration order. */
export async function tellPrivacyListeners(event: PrivacyEvent, log: Pick<Log, 'warn'>): Promise<ListenersOutcome> {
  let listeners: PrivacyListener[];
  try {
    listeners = (await DI.resolve(Array.ofType(PrivacyListener))) ?? [];
  } catch (err) {
    log.warn(errorOf(err), `privacy: the listeners of a ${event.type} event could not be resolved`);
    // A required listener may be among them: the call cannot know it was told.
    return { failures: [{ listener: 'PrivacyListener', error: errorOf(err).message }] };
  }
  const failures: ListenerFailure[] = [];
  let audit: AuditErasureOutcome | undefined;
  for (const listener of listeners) {
    try {
      const result = await listener.on(event);
      if (result && result.audit) audit = merged(audit, result.audit);
    } catch (err) {
      log.warn(errorOf(err), `privacy: ${listener.constructor.name} failed on a ${event.type} event`);
      if (listener.required === true) failures.push({ listener: listener.constructor.name, error: errorOf(err).message });
    }
  }
  return { failures, ...(audit ? { audit } : {}) };
}
