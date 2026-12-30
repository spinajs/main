import { DI } from '@spinajs/di';
import { DbClock } from '@spinajs/durable';
import { WorkflowDefinition, WorkflowInstanceModel } from '../../src/index.js';
import { ActivationContext, type ActivationInit } from '../../src/context.js';
import { InstanceStore } from '../../src/store.js';
import { Journal } from '../../src/journal.js';
import type { WorkflowConfig } from '../../src/workflow-config.js';
import type { RegisteredWorkflow } from '../../src/registry.js';

/** The `workflow` section of an app that configures nothing. */
export const WORKFLOW_DEFAULTS: WorkflowConfig = {
  enabled: true,
  tick: 1000,
  concurrency: 10,
  leaseTtl: 60_000,
  shutdownGrace: 30_000,
  maxStepResultBytes: 262_144,
  compensateOnCancel: false,
  compensationTimeout: 180_000,
  retry: { attempts: 3, backoff: 'exponential', delay: '1s', maxDelay: '5m' },
  outbox: 'when-used',
};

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
  const store = await DI.resolve(InstanceStore, [owner]);
  const clock = await DI.resolve(DbClock);
  const claim = await store.lease.claim(store.target(instanceId), owner, 60_000, await clock.sync());
  if (!claim) throw new Error(`could not claim ${instanceId}`);
  const abort = new AbortController();
  const journal = await Journal.load(instanceId);
  const init: ActivationInit = {
    instance: await WorkflowInstanceModel.where('Id', instanceId).first(),
    definition: HARNESS_DEFINITION,
    journal,
    store,
    epoch: claim.epoch,
    config: WORKFLOW_DEFAULTS,
    signal: abort.signal,
    onLeaseLost: () => abort.abort('lease-lost'),
    onCrash: () => abort.abort('crashed'),
    onJournalFailed: () => abort.abort('journal-failed'),
    ...over,
  };
  const ctx = DI.resolve(ActivationContext, [init]);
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
