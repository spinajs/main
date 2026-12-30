import { Injectable, LazyInject, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import type { SerializedError, StepKind, WorkflowStatus } from './contract.js';

/** An instance as it was when the event was raised; frozen, so a listener cannot change it. */
export interface WorkflowInstanceSnapshot {
  readonly id: string;
  readonly workflow: string;
  readonly version: number;
  /** null for an instance of no tenant. */
  readonly tenant: string | null;
  /** The W3C traceparent of the code that started the instance. */
  readonly traceParent: string | null;
}

export type WorkflowLifecycleEvent =
  | { readonly type: 'instance.started'; readonly instance: WorkflowInstanceSnapshot }
  | { readonly type: 'instance.signalled'; readonly instance: WorkflowInstanceSnapshot; readonly signal: string }
  | { readonly type: 'instance.cancel-requested'; readonly instance: WorkflowInstanceSnapshot }
  | { readonly type: 'instance.retry-requested'; readonly instance: WorkflowInstanceSnapshot }
  | {
      readonly type: 'step.finished';
      readonly instance: WorkflowInstanceSnapshot;
      readonly step: string;
      readonly kind: Exclude<StepKind, 'compensate'>;
      readonly status: 'succeeded' | 'failed';
      readonly attempt: number;
      readonly durationMs: number;
      readonly error: SerializedError | null;
    }
  | { readonly type: 'step.compensated'; readonly instance: WorkflowInstanceSnapshot; readonly step: string; readonly status: 'succeeded' | 'failed' }
  | { readonly type: 'instance.finished'; readonly instance: WorkflowInstanceSnapshot; readonly status: WorkflowStatus; readonly reason: string | null };

/**
 * Told after the journal write committed, at most once: a crash between the commit and the listener loses the event.
 * A listener cannot change a step, and one that throws is logged. `instance.*` requests are told in the caller's async
 * context, step and finish events in the activation's.
 */
export abstract class WorkflowLifecycleListener {
  public abstract on(event: WorkflowLifecycleEvent): Promise<void>;
}

/** @internal */
export function instanceSnapshot(row: { Id: string; Workflow: string; Version: number; Tenant?: string | null; TraceParent?: string | null }): WorkflowInstanceSnapshot {
  return Object.freeze({ id: row.Id, workflow: row.Workflow, version: row.Version, tenant: row.Tenant ?? null, traceParent: row.TraceParent ?? null });
}

@Singleton()
@Injectable()
export class WorkflowLifecycle {
  @Logger('WORKFLOW')
  protected Log: Log;

  @LazyInject(Array.ofType(WorkflowLifecycleListener))
  protected Listeners: Promise<WorkflowLifecycleListener[]>;

  /** Never rejects. Listeners are resolved on every event and told one after another, in registration order. */
  public async tell(event: WorkflowLifecycleEvent): Promise<void> {
    const about = { instanceId: event.instance.id, event: event.type };
    let listeners: WorkflowLifecycleListener[];
    try {
      listeners = await this.Listeners;
    } catch (err) {
      this.Log.warn({ ...about, error: err }, 'workflow: the lifecycle listeners of a ${event} event of instance ${instanceId} could not be resolved');
      return;
    }
    const frozen = Object.freeze(event);
    for (const listener of listeners) {
      try {
        await listener.on(frozen);
      } catch (err) {
        this.Log.warn({ ...about, listener: listener.constructor.name, error: err }, 'workflow: ${listener} failed on a ${event} event of instance ${instanceId}');
      }
    }
  }
}
