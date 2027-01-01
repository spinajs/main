import type { Constructor } from '@spinajs/di';
import type { NormalizedRetry, RetryPolicyOptions } from '@spinajs/durable';
import type { QueueJob } from '@spinajs/queue';
import type { ScheduleSpec } from './time/spec.js';
import type { ScheduledTask } from './ScheduledTask.js';

export type Duration = number | string;
export type MisfireOption = 'skip' | 'run-once' | `catch-up(${number})`;

/** `'each'`: one instance of the schedule per active tenant, every run inside its tenant. */
export type ScheduleTenancyMode = 'none' | 'each';

export interface ScheduleOptions {
  cron?: string;
  every?: Duration;
  at?: string;
  manual?: boolean;
  timezone?: string;
  jitter?: Duration;
  misfire?: MisfireOption;
  misfireThreshold?: Duration;
  overlap?: 'skip' | 'queue';
  runOn?: 'leader' | 'all';
  emit?: Constructor<QueueJob>;
  /** JSON Schema for parameters of manual runs. */
  params?: object;
  retry?: RetryPolicyOptions;
  resumable?: boolean;
  timeout?: Duration;
  pauseAfterFailures?: number;
  enabled?: boolean;
  /** Default `'none'`: one global instance. */
  tenancy?: ScheduleTenancyMode;
}

export interface ConfigScheduleEntry extends Omit<ScheduleOptions, 'emit' | 'retry'> {
  name: string;
  /** Class name of a `@Schedule` class. */
  task?: string;
  retry?: Omit<RetryPolicyOptions, 'retryOn'>;
}

export type MisfirePolicy = { kind: 'skip' } | { kind: 'run-once' } | { kind: 'catch-up'; max: number };

export interface ScheduleDefinition {
  name: string;
  spec: ScheduleSpec;
  jitterMs: number;
  misfire: MisfirePolicy;
  misfireThresholdMs: number;
  overlap: 'skip' | 'queue';
  runOn: 'leader' | 'all';
  emit?: Constructor<QueueJob>;
  paramsSchema?: object;
  retry?: NormalizedRetry;
  resumable: boolean;
  timeoutMs?: number;
  pauseAfterFailures?: number;
  enabled: boolean;
  tenancy: ScheduleTenancyMode;
  task: Constructor<ScheduledTask>;
  source: 'decorator' | 'config' | 'builtin';
}

export interface SchedulerConfig {
  enabled: boolean;
  tick: number;
  leaseTtl: number;
  shutdownGrace: number;
  progressFlush: number;
  /** Cap per run for each of the `log`, `message` and `progress` journal kinds. */
  runLogLimit: number;
  maxStepResultBytes: number;
  /** How long an emitted run waits for its `queue_jobs` row before it fails; the schedule's `timeout` when longer. */
  emitTimeout: Duration;
  retention: { enabled: boolean; schedule: string; runs: Duration; logs: Duration; errors: Duration };
  events: { pollInterval: number };
  cli: { http?: { baseUrl: string; headers?: Record<string, string> } };
  /** Per-tenant schedules: how often their instances follow the active tenants, and how many tenant runs one replica runs at once. */
  tenancy: { reconcileInterval: number; concurrency: number };
  schedules: ConfigScheduleEntry[];
}
