import { DI } from '@spinajs/di';
import { Clock, DbClock, FaultInjector, RowLease } from '@spinajs/durable';
import type { Log } from '@spinajs/log-common';
import { WorkflowDefinition, WorkflowInstanceModel } from '../../src/index.js';
import { ActivationContext, type ActivationInit } from '../../src/context.js';
import { InstanceStore } from '../../src/store.js';
import { Journal } from '../../src/journal.js';
import { resolveWorkflowConfig, type WorkflowSection } from '../../src/workflow-config.js';
import { workflowDriver } from '../../src/sql.js';
import type { RegisteredWorkflow } from '../../src/registry.js';

/** The `workflow` section of an app that configures nothing. */
export const WORKFLOW_DEFAULTS: WorkflowSection = {
  enabled: true,
  tick: 1000,
  concurrency: 10,
  leaseTtl: 60_000,
  shutdownGrace: 30_000,
  maxStepResultBytes: 262_144,
  compensateOnCancel: false,
  retry: { attempts: 3, backoff: 'exponential', delay: '1s', maxDelay: '5m' },
  outbox: 'when-used',
};

const noop = (): void => undefined;
export const quietLog: Log = { child: () => quietLog, trace: noop, debug: noop, info: noop, warn: noop, error: noop, success: noop } as unknown as Log;

export class HarnessWorkflow extends WorkflowDefinition {
  public run(): Promise<void> {
    return Promise.resolve();
  }
}

export const HARNESS_DEFINITION: RegisteredWorkflow = { name: 'harness', version: 1, options: {}, target: HarnessWorkflow, timeoutMs: null };

export interface Harness {
  ctx: ActivationContext;
  abort: AbortController;
  store: InstanceStore;
  journal: Journal;
  release(): Promise<void>;
}

/** Claims `instanceId` as replica `owner` and builds the context an engine would. */
export async function activation(instanceId: string, over: Partial<ActivationInit> = {}, owner = 'r1'): Promise<Harness> {
  const driver = await workflowDriver();
  const store = new InstanceStore(new RowLease(driver), owner);
  const clock = await DI.resolve(DbClock);
  const claim = await store.lease.claim(store.target(instanceId), owner, 60_000, await clock.sync());
  if (!claim) throw new Error(`could not claim ${instanceId}`);
  const abort = new AbortController();
  const journal = await Journal.load(instanceId);
  const ctx = new ActivationContext({
    instance: await WorkflowInstanceModel.where('Id', instanceId).first(),
    definition: HARNESS_DEFINITION,
    journal,
    store,
    epoch: claim.epoch,
    clock,
    faults: await DI.resolve(FaultInjector),
    config: resolveWorkflowConfig(WORKFLOW_DEFAULTS),
    signal: abort.signal,
    log: quietLog,
    onLeaseLost: () => abort.abort('lease-lost'),
    onCrash: () => abort.abort('crashed'),
    onJournalFailed: () => abort.abort('journal-failed'),
    timers: await DI.resolve(Clock),
    ...over,
  });
  return {
    ctx,
    abort,
    store,
    journal,
    release: async () => {
      await ctx.drain();
      await store.release(instanceId, claim.epoch);
    },
  };
}
