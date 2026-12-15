import { DI, Injectable } from '@spinajs/di';

export type TenantLifecycleAction = 'tenant.provision' | 'tenant.suspend' | 'tenant.resume' | 'tenant.export' | 'tenant.delete';

export interface TenantLifecycleEvent {
  readonly action: TenantLifecycleAction;
  readonly tenant: string;
  readonly outcome: 'attempt' | 'ok' | 'failed';
  readonly reason?: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

/**
 * Where the lifecycle reports what it did; `@spinajs/tenancy-orm/audit` writes it to the audit trail. A rejected
 * `attempt` stops the operation before it changed anything; a rejected `ok` reaches the caller of a finished one.
 */
export abstract class TenantLifecycleEvents {
  /** The import that registers this sink, recorded on a tenant like a data part's (BET7-H-R2); none for the default. */
  public readonly module: string | undefined = undefined;

  public abstract record(event: TenantLifecycleEvent): Promise<void>;
}

@Injectable(TenantLifecycleEvents)
export class NoTenantLifecycleEvents extends TenantLifecycleEvents {
  public record(): Promise<void> {
    return Promise.resolve();
  }
}

export async function recordLifecycleEvent(event: TenantLifecycleEvent): Promise<void> {
  await (await DI.resolve(TenantLifecycleEvents)).record(event);
}
