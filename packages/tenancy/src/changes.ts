import { AsyncService, DI, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { ListenerSet } from '@spinajs/util';
import { tenantRef } from './scope.js';

/** A tenant whose record changed (state, slug, domains, placement, settings); without `tenant`, every tenant. */
export interface TenantChange {
  readonly tenant?: string;
}

/**
 * Tells the registry caches that a tenant changed, so they forget it before `tenancy.registryCacheMs` runs out. The
 * default bus reaches the current process only; register a bus that reaches other processes to tell them too.
 */
export abstract class TenantChangeBus extends AsyncService {
  public abstract publish(change: TenantChange): Promise<void>;

  /** Returns the unsubscribe function. */
  public abstract subscribe(listener: (change: TenantChange) => void): () => void;
}

/** Delivers each change synchronously to the listeners of this process. */
@Singleton()
@Injectable(TenantChangeBus)
export class InProcessTenantChangeBus extends TenantChangeBus {
  @Logger('tenancy')
  protected Log!: Log;

  private readonly listeners = new ListenerSet<TenantChange>((error) => this.warn(error, 'A tenant change listener failed'));

  public publish(change: TenantChange): Promise<void> {
    this.deliver(change);
    return Promise.resolve();
  }

  public subscribe(listener: (change: TenantChange) => void): () => void {
    return this.listeners.add(listener);
  }

  /** A failing listener must not stop the others, nor the change that published. */
  protected deliver(change: TenantChange): void {
    this.listeners.emit(change);
  }

  protected warn(error: unknown, message: string): void {
    try {
      this.Log.warn({ error }, message);
    } catch {
      // A logger that fails must not fail the change.
    }
  }
}

/**
 * Makes the registry caches that the container's bus reaches forget `tenant`, or every tenant. Call it after a tenant
 * was created or changed.
 *
 * @throws InvalidArgument for a value that is not a tenant id
 */
export async function tenantChanged(tenant?: string, container: IContainer = DI.RootContainer): Promise<void> {
  const change: TenantChange = tenant === undefined ? {} : { tenant: tenantRef(tenant).id };
  const bus = await container.resolve(TenantChangeBus);
  await bus.publish(change);
}
