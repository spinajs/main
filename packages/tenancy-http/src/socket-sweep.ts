import { AsyncService, Autoinject, Container, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { SocketHub } from '@spinajs/http-socket';
import type { SocketConnection } from '@spinajs/http-socket';
import { Log, Logger } from '@spinajs/log';
import { TenantChangeBus, isTenantId, tenantRegistry } from '@spinajs/tenancy';
import type { TenantRecord } from '@spinajs/tenancy';

/** What the client reads in the `sys.disconnect` notice of a socket whose tenant is no longer active. */
export const TENANT_CLOSED_REASON = 'tenant unavailable';

/** The tenant id of a stored connection context's tenant scope; undefined for no scope and the all-tenants scope. */
export function storedTenant(context: Readonly<Record<string, unknown>>): string | undefined {
  const scope: unknown = context.Tenant;
  if (scope === null || typeof scope !== 'object' || Reflect.get(scope, 'kind') !== 'tenant') return undefined;
  const tenant: unknown = Reflect.get(scope, 'tenant');
  const id: unknown = tenant !== null && typeof tenant === 'object' ? Reflect.get(tenant, 'id') : undefined;
  return isTenantId(id) ? id : undefined;
}

const isActive = (record: TenantRecord | undefined): boolean => record?.state === 'active';

/**
 * Ends this process's sockets of a tenant that is no longer active (suspended, deleting, deleted or unknown), with or
 * without a session and whatever `http.socket.auth.revalidateMs` says: when the TenantChangeBus delivers the tenant's
 * change here, and in a sweep every `periodMs` for a change this process did not hear.
 */
@Injectable()
export class TenantSocketSweep extends AsyncService {
  @Logger('tenancy-http')
  protected Log: Log;

  @Autoinject(Container)
  protected Container: IContainer;

  @Autoinject(SocketHub)
  protected Hub: SocketHub;

  protected readonly periodMs: number = 5_000;

  private stopListening: (() => void) | undefined;

  private timer: ReturnType<typeof setInterval> | undefined;

  private sweeping: Promise<void> | undefined;

  public override async resolve(): Promise<void> {
    const bus = await this.Container.resolve(TenantChangeBus);
    this.stopListening = bus.subscribe((change) => {
      this.afterChange(change.tenant).catch((error: unknown) => this.Log.warn({ error, tenant: change.tenant ?? '*' }, 'Sockets of tenant ${tenant}: the check after a tenant change failed'));
    });
    this.timer = setInterval(() => {
      this.sweep().catch((error: unknown) => this.Log.warn({ error }, 'The sweep of tenant sockets failed'));
    }, this.periodMs);
    this.timer.unref();
    await super.resolve();
  }

  public override async dispose(): Promise<void> {
    this.stopListening?.();
    this.stopListening = undefined;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.sweeping;
    await super.dispose();
  }

  /** @internal One pass over this process's sockets; a pass already running is shared. */
  public sweep(): Promise<void> {
    this.sweeping ??= this.closeInactive().finally(() => {
      this.sweeping = undefined;
    });
    return this.sweeping;
  }

  // Drops the cache entry itself: a bus calls its listeners in its own order, TenancyServices' among them.
  private async afterChange(tenant: string | undefined): Promise<void> {
    const registry = await tenantRegistry(this.Container);
    registry.invalidate(tenant);
    if (tenant === undefined) {
      // A pass in flight may have read some tenants before this change: wait for it, then check every tenant again.
      await this.sweeping?.catch(() => undefined);
      // dispose() unsubscribes first: a change that waited across it starts no pass on a disposed hub.
      if (this.stopListening === undefined) return;
      return this.sweep();
    }
    const sockets = this.socketsByTenant().get(tenant);
    if (sockets === undefined) return;
    const active = await registry.get(tenant).then(isActive, (error: unknown) => {
      this.Log.warn({ error, tenant }, 'Sockets of tenant ${tenant}: the registry failed after a change of the tenant; they are closed');
      return false;
    });
    if (!active) this.close(tenant, sockets);
  }

  private async closeInactive(): Promise<void> {
    const byTenant = this.socketsByTenant();
    if (byTenant.size === 0) return;
    const registry = await tenantRegistry(this.Container);
    for (const [tenant, sockets] of byTenant) {
      // An outage of the registry must not close every socket of every process at once.
      const active = await registry.get(tenant).then(isActive, (error: unknown) => {
        this.Log.warn({ error, tenant }, 'Sockets of tenant ${tenant}: the registry failed in the sweep; they stay until the next sweep');
        return true;
      });
      if (!active) this.close(tenant, sockets);
    }
  }

  private socketsByTenant(): Map<string, SocketConnection[]> {
    const byTenant = new Map<string, SocketConnection[]>();
    for (const connection of this.Hub.Connections.values()) {
      const tenant = connection.connected ? storedTenant(connection.context) : undefined;
      if (tenant === undefined) continue;
      const sockets = byTenant.get(tenant);
      if (sockets === undefined) byTenant.set(tenant, [connection]);
      else sockets.push(connection);
    }
    return byTenant;
  }

  private close(tenant: string, sockets: readonly SocketConnection[]): void {
    let count = 0;
    for (const connection of sockets) {
      if (!connection.connected) continue;
      // As the principal guard closes: no more pushes, and connection state recovery never restores it.
      connection.markClosing();
      connection.disconnect(TENANT_CLOSED_REASON);
      count += 1;
    }
    this.Log.info({ tenant, count }, 'Closed ${count} socket(s) of tenant ${tenant}: it is no longer active');
  }
}
