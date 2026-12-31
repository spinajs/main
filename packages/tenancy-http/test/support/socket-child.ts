import { SocketHub } from '@spinajs/http-socket';
import { tenantChanged } from '@spinajs/tenancy';
import '../../src/socket.js';
import { TenantSocketSweep, storedTenant } from '../../src/socket-sweep.js';
import { startSocketApp } from './sockets.js';
import { IdleTenantSocketSweep, field } from './socket-tenants.js';

// IPC stands in for a cross-process TenantChangeBus (tenancy-cache's MessageBusTenantChangeBus): a message is what this process receives.
const sockets = await startSocketApp('loopback', { registry: 'FileTenantRegistry' }, undefined, { register: (c) => c.register(IdleTenantSocketSweep).as(TenantSocketSweep), revalidateMs: 0 });
const hub = await sockets.app.resolve(SocketHub);

async function handle(message: unknown): Promise<void> {
  const tenant = field(message, 'tenant');
  if (typeof tenant === 'string') await tenantChanged(tenant, sockets.app.container);
  if (field(message, 'report') === true) {
    process.send?.({ open: [...hub.Connections.values()].filter((c) => c.connected).map((c) => storedTenant(c.context) ?? null) });
  }
  if (field(message, 'exit') === true) {
    await sockets.close();
    process.disconnect();
  }
}

process.on('message', (message: unknown) => {
  handle(message).catch((error: unknown) => process.stderr.write(`socket-child: ${String(error)}\n`));
});
process.send?.({ url: sockets.url });
