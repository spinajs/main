import type { RetryPolicyOptions } from '@spinajs/durable';

/** The ORM connection alias of every workflow table; the package config maps it to `default`. */
export const WORKFLOW_CONNECTION = 'workflow';

/** The `workflow` section as the schema leaves it: every key but `compensationTimeout` has a schema default. */
export interface WorkflowSection {
  /** Starts the `WorkflowWorker` loop on this replica. */
  enabled: boolean;
  tick: number;
  /** Activations one replica runs at a time. */
  concurrency: number;
  leaseTtl: number;
  shutdownGrace: number;
  maxStepResultBytes: number;
  compensateOnCancel: boolean;
  /** How long one compensation may run before its signal aborts and it is retried; 3 x `leaseTtl` unless set. */
  compensationTimeout?: number;
  /** Step retry policy when neither the step nor the `@Workflow` options name one. */
  retry: RetryPolicyOptions;
  /** 'required': the engine refuses to boot unless the outbox covers the workflow connection; 'when-used': ctx.emit fails instead. */
  outbox: 'when-used' | 'required';
}

export interface WorkflowConfig extends WorkflowSection {
  compensationTimeout: number;
}

export function resolveWorkflowConfig(section: WorkflowSection): WorkflowConfig {
  return { ...section, compensationTimeout: section.compensationTimeout ?? 3 * section.leaseTtl };
}
