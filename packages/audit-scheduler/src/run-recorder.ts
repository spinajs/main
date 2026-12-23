import { AsyncLocalStorage } from 'node:async_hooks';
import { audit, trailConfig } from '@spinajs/audit';
import type { AuditWriteOptions } from '@spinajs/audit';
import { Config } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { SchedulerLifecycleListener } from '@spinajs/scheduler';
import type { SchedulerLifecycleEvent } from '@spinajs/scheduler';

import type { AuditSchedulerConfig } from './rules.js';
import { lifecycleEvent, runRules } from './run-rules.js';

// Resolved on every call, never cached: see packages/log/src/context.ts.
const requestStore = (): AsyncLocalStorage<Record<string, unknown>> => DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;

/** Records the run events `audit.scheduler.runs` selects as `action` events with the schedule as their subject. */
@Injectable(SchedulerLifecycleListener)
export class SchedulerAuditRunRecorder extends SchedulerLifecycleListener {
  @Config('audit.scheduler')
  protected Section!: AuditSchedulerConfig;

  public async on(event: SchedulerLifecycleEvent): Promise<void> {
    const rules = runRules(this.Section);
    if (!rules.records(event)) return;

    const trail = trailConfig(rules.trail);
    // The run already ended: its record cannot refuse it.
    const options: AuditWriteOptions = trail.onFailure === 'reject' ? { trail: trail.name, mode: 'confirmed', onFailure: 'continue' } : { trail: trail.name };
    // The code that ends a run keeps the request store of whoever woke the loop or cancelled the run: in an empty one
    // the actor is the unattended principal, not the last person who called the scheduler.
    await requestStore().run({}, () => audit().record(lifecycleEvent(event), options));
  }
}
