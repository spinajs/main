import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import type { TriggeredBy } from './contract.js';

export type SchedulerAction =
  | 'run'
  | 'cancel'
  | 'retry'
  | 'retry-failed'
  | 'pause'
  | 'resume'
  | 'error-status'
  | 'prune';

export const SCHEDULER_ACTIONS: readonly SchedulerAction[] = [
  'run',
  'cancel',
  'retry',
  'retry-failed',
  'pause',
  'resume',
  'error-status',
  'prune',
];

export interface SchedulerActionInfo {
  readonly action: SchedulerAction;
  readonly triggeredBy: TriggeredBy;
  /** What the caller asked for, before anything was checked. */
  readonly request: Readonly<Record<string, unknown>>;
}

/** What the action did, known once it ran. */
export type SchedulerActionDetails = Readonly<Record<string, unknown>>;

/**
 * Wraps every action a caller takes through `SchedulerService`: its checks and its writes run inside `next()`.
 * Throwing before `next()` refuses the action. `next()` must be called once; it resolves with what the action did
 * and rejects with the action's own error. Runs in the caller's async context.
 */
export abstract class SchedulerActionHook {
  /** A lower order is further out; among hooks of one order, the first registered. */
  public readonly order: number = 0;

  public abstract aroundAction(
    info: SchedulerActionInfo,
    next: () => Promise<SchedulerActionDetails>,
  ): Promise<SchedulerActionDetails>;
}

// Resolved on every call, as the queue's hooks are: a hook registered after the service resolved still applies.
export async function runSchedulerActionHooks(
  info: SchedulerActionInfo,
  work: () => Promise<SchedulerActionDetails>,
): Promise<SchedulerActionDetails> {
  const registered: SchedulerActionHook[] = (await DI.resolve(Array.ofType(SchedulerActionHook))) ?? [];
  // Array.prototype.sort is stable, so hooks of one order keep their registration order.
  const chain = [...registered].sort((a, b) => a.order - b.order);
  const state: { running: boolean; succeeded: boolean; failed?: { error: unknown } } = {
    running: false,
    succeeded: false,
  };

  const once = async (): Promise<SchedulerActionDetails> => {
    if (state.running || state.succeeded) {
      throw new InvalidOperation(`a SchedulerActionHook ran the '${info.action}' action twice`);
    }
    state.running = true;
    try {
      const details = await work();
      state.succeeded = true;
      state.failed = undefined;
      return details;
    } catch (error) {
      state.failed = { error };
      throw error;
    } finally {
      state.running = false;
    }
  };

  // async: a hook written without it that throws still makes the next() of the hook outside it reject
  return chain.reduceRight<() => Promise<SchedulerActionDetails>>(
    (next, hook) => async () => {
      const details = await hook.aroundAction(info, next);
      // an action that failed or did not run is never a success, for the caller or for any hook outside it
      if (state.failed === undefined && !state.succeeded) {
        state.failed = {
          error: new InvalidOperation(`a SchedulerActionHook ended the '${info.action}' action without running it`),
        };
      }
      if (state.failed !== undefined) throw state.failed.error;
      return details;
    },
    once,
  )();
}
