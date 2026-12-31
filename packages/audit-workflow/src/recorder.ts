import { AsyncLocalStorage } from 'node:async_hooks';
import { audit, trailConfig } from '@spinajs/audit';
import type { AuditWriteOptions } from '@spinajs/audit';
import { Config } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { WorkflowLifecycleListener } from '@spinajs/workflow';
import type { WorkflowLifecycleEvent } from '@spinajs/workflow';

import { CALLER_EVENTS, traceIdOf, workflowAuditEvent, workflowAuditRules } from './rules.js';
import type { AuditWorkflowConfig } from './rules.js';

// Resolved on every call, never cached: see packages/log/src/context.ts.
const requestStore = (): AsyncLocalStorage<Record<string, unknown>> => DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;

/** Records the workflow lifecycle events `audit.workflow` selects as `action` events with the instance as their subject. */
@Injectable(WorkflowLifecycleListener)
export class WorkflowAuditRecorder extends WorkflowLifecycleListener {
  @Config('audit.workflow')
  protected Section!: AuditWorkflowConfig | undefined;

  public async on(event: WorkflowLifecycleEvent): Promise<void> {
    const rules = workflowAuditRules(this.Section);
    if (!rules?.records(event)) return;

    const trail = trailConfig(rules.trail);
    // The step or the instance already committed: its record cannot refuse it.
    const options: AuditWriteOptions = trail.onFailure === 'reject' ? { trail: trail.name, mode: 'confirmed', onFailure: 'continue' } : { trail: trail.name };
    const input = workflowAuditEvent(event);
    if (CALLER_EVENTS.has(event.type)) {
      await audit().record(input, options);
      return;
    }
    // An activation keeps whatever principal drove the engine's tick: the actor is the unattended principal instead.
    // The tenant scope the activation entered stays, so the event names the instance's tenant.
    const scope: unknown = requestStore().getStore()?.Tenant;
    const traceId = traceIdOf(event.instance.traceParent);
    const store: Record<string, unknown> = { ...(scope === undefined ? {} : { Tenant: scope }), ...(traceId === undefined ? {} : { traceId }) };
    await requestStore().run(store, () => audit().record(input, options));
  }
}
