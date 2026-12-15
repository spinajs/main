import { AsyncLocalStorage } from 'node:async_hooks';
import { DI, Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { SYSTEM } from '@spinajs/principal';
import type { Principal } from '@spinajs/principal';
import { PermanentJobFailure, QueueHeaders, QueueMessageHook, deleteOutboxMessages, jobOptions } from '@spinajs/queue';
import type { IQueueMessage } from '@spinajs/queue';
import type { TenantScope } from './contracts.js';
import type { TenantDataPartContext } from './index.js';
import { TenantUnavailable } from './errors.js';
import { TenantDataPart, admitTenant, allTenantsScope, assertDeletingTenant, currentTenant, isTenantId, tenantAccess, tenantRegistry, tenantScope, tenantScopeOf } from './index.js'; // the entry registers the registries: a consumer may load nothing else
import { establishTenantScope } from './scope.js';

const ALL = '*:';

/** Below authz-queue's hook (order -50): the tenant is in place when that hook checks a job's `access`. */
export const TENANT_QUEUE_HOOK_ORDER = -100;

/** The tenant id, or `*:` and the URI-encoded reason for the cross-tenant scope; a tenant id never holds `*`. */
export function encodeTenantHeader(scope: TenantScope): string {
  return scope.kind === 'tenant' ? scope.tenant.id : `${ALL}${encodeURIComponent(scope.reason)}`;
}

export function decodeTenantHeader(value: string | undefined): TenantScope | undefined {
  if (value === undefined) return undefined;
  if (!value.startsWith(ALL)) return isTenantId(value) ? tenantScopeOf(value) : undefined;
  try {
    return allTenantsScope(decodeURIComponent(value.slice(ALL.length)));
  } catch {
    return undefined;
  }
}

/** Writes the emitter's tenant scope into `x-spinajs-tenant` and runs the handler in the scope the message names. */
@Injectable(QueueMessageHook)
export class TenantQueueHook extends QueueMessageHook {
  public override readonly order: number = TENANT_QUEUE_HOOK_ORDER;

  @Logger('tenancy')
  protected Log: Log;

  public beforeEmit(message: IQueueMessage): void {
    // Whatever the caller put there is dropped, in any letter case: only the ambient scope may be named.
    const headers = Object.fromEntries(Object.entries(message.Headers ?? {}).filter(([name]) => name.toLowerCase() !== QueueHeaders.Tenant));
    const scope = tenantScope();
    if (scope) headers[QueueHeaders.Tenant] = encodeTenantHeader(scope);

    if (Object.keys(headers).length > 0) message.Headers = headers;
    else delete message.Headers;
  }

  // The scope is always replaced, never inherited: a consumer can run inside its emitter's async context.
  public async aroundHandle<T>(message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    const tenancy = jobOptions(message).tenancy ?? 'carry';
    if (tenancy === 'none') return establishTenantScope(undefined, next);

    // Typed as a string, but a body-only transport (SQS) hands over whatever the publisher put in the JSON.
    const raw: unknown = message.Headers?.[QueueHeaders.Tenant];
    const scope = typeof raw === 'string' ? decodeTenantHeader(raw) : undefined;
    if (tenancy === 'carry' && raw !== undefined && scope === undefined) {
      // Only version skew or tampering writes such a value; a cross-tenant reason can be long.
      const detail = typeof raw === 'string' ? { header: raw.slice(0, 64), length: raw.length } : { type: typeof raw };
      this.Log.warn({ messageName: message.Name, ...detail }, 'Message ${messageName} carries a malformed tenant header; its handler runs with no tenant scope');
    }
    if (tenancy === 'required' && scope?.kind !== 'tenant') {
      throw new PermanentJobFailure('tenant_required', `${message.Name} needs a tenant and the message carries ${scope ? 'the cross-tenant scope' : 'none'}`);
    }
    if (scope?.kind === 'tenant') await this.admit(message, scope.tenant.id);
    return establishTenantScope(scope, next);
  }

  /** The outbox relay sends no message of a tenant that is deleting or deleted, whenever the row was written. */
  public override async beforeRelay(message: IQueueMessage): Promise<boolean> {
    const raw: unknown = message.Headers?.[QueueHeaders.Tenant];
    const scope = typeof raw === 'string' ? decodeTenantHeader(raw) : undefined;
    if (scope?.kind !== 'tenant') return true;
    const state = (await (await tenantRegistry()).get(scope.tenant.id))?.state;
    return state !== 'deleting' && state !== 'deleted';
  }

  // The header says which tenant, the registry whether it may run now: the tenant can be suspended or gone since the emit.
  private async admit(message: IQueueMessage, tenant: string): Promise<void> {
    try {
      await admitTenant(tenant);
    } catch (error) {
      if (!(error instanceof TenantUnavailable)) {
        // Retried like any failure: the registry may answer next time, and a retry asks it again.
        this.Log.error({ error, messageName: message.Name, tenant }, 'Message ${messageName} refused: the tenant registry failed to look up tenant ${tenant}');
        throw error;
      }
      this.Log.warn({ messageName: message.Name, tenant, reason: error.reason }, 'Message ${messageName} refused: tenant ${tenant} is not admitted (${reason})');
      const failure = new PermanentJobFailure('tenant_unavailable', `${message.Name} cannot run in tenant "${tenant}": ${error.message}`);
      // Non-enumerable, as Exception defines it: a spread or a serialiser of the failure does not copy the registry's error.
      Object.defineProperty(failure, 'cause', { value: error });
      throw failure;
    }
  }
}

/** Inside authz-queue's hook (-50), where the principal the job runs as is in place. */
export const TENANT_INITIATOR_HOOK_ORDER = -40;

// authz-queue's hook puts the principal a job runs as under this key of the shared request store. SYSTEM is no member
// of any tenant and cannot leave one: a job SYSTEM emitted is not asked (PrincipalAttributeTenantAccess would refuse it).
function ambientPrincipal(): Principal | undefined {
  const principal: unknown = (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).getStore()?.Principal;
  return principal !== SYSTEM && isAuthenticated(principal) ? principal : undefined;
}

function isAuthenticated(value: unknown): value is Principal {
  return value !== null && typeof value === 'object' && Reflect.get(value, 'authenticated') === true && typeof Reflect.get(value, 'type') === 'string' && typeof Reflect.get(value, 'id') === 'string';
}

/**
 * A job that runs as its initiator runs in its tenant only while the initiator may still enter it. Outside a tenant, for
 * another `runAs`, for SYSTEM, or without an authenticated principal (no initiator was stamped) it checks nothing.
 */
@Injectable(QueueMessageHook)
export class TenantInitiatorQueueHook extends QueueMessageHook {
  public override readonly order: number = TENANT_INITIATOR_HOOK_ORDER;

  public beforeEmit(_message: IQueueMessage): void {}

  public async aroundHandle<T>(message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    const tenant = currentTenant();
    const principal = ambientPrincipal();
    if (jobOptions(message).runAs !== 'initiator' || tenant === undefined || principal === undefined) return next();
    const record = await (await tenantRegistry()).get(tenant.id);
    if (record === undefined || !(await (await tenantAccess()).canEnter(principal, record))) {
      throw new PermanentJobFailure('tenant_forbidden', `${message.Name} runs as ${principal.type}:${principal.id}, who may no longer enter tenant "${tenant.id}"`);
    }
    return next();
  }
}

/** The outbox rows of a deleted tenant are dropped, not sent (owner answer TL-16 = A). */
@Injectable(TenantDataPart)
export class TenantOutboxPart extends TenantDataPart {
  public readonly name = 'outbox';

  public readonly order = 900;

  public readonly module = '@spinajs/tenancy/queue';

  /** A message emitted inside tenant `id`; the cross-tenant scope is no tenant's. */
  public static isOf(id: string): (message: IQueueMessage) => boolean {
    return (message) => {
      const raw: unknown = message.Headers?.[QueueHeaders.Tenant];
      const scope = typeof raw === 'string' ? decodeTenantHeader(raw) : undefined;
      return scope?.kind === 'tenant' && scope.tenant.id === id;
    };
  }

  public async purge(context: TenantDataPartContext): Promise<void> {
    await this.sweep(context);
  }

  public override async sweep(context: TenantDataPartContext): Promise<number> {
    assertDeletingTenant(context, 'the outbox messages');
    return deleteOutboxMessages(TenantOutboxPart.isOf(context.tenant.id));
  }
}
