import { DI } from '@spinajs/di';
import { IQueueConnectionOptions } from '@spinajs/queue';
import { AmqpQueueClient } from './connection.js';
import { checkOptions, Configuration } from '@spinajs/configuration';
import type { IAmqpConnectionOptions } from './options.js';

/**
 * Create factory func that sets client-id to connection by app name.
 * We cannot have two connections with the same ID, so by default we take app-name
 * with APP_ENV and then name from options. A `clientId` set in the options wins.
 *
 * This way we can share the same config/connections across multiple apps.
 */
DI.register(async (container, options: IQueueConnectionOptions) => {
  const cfg = container.get(Configuration)!;
  const appName = cfg.get<string>('app.name', 'no-app');
  const env = cfg.get<string>('process.env.APP_ENV', 'development');

  // an entry of queue.connections is checked already, one given to DI.resolve() is not
  const checked = checkOptions(AmqpQueueClient, options) as IAmqpConnectionOptions;
  const c = new AmqpQueueClient({
    ...checked,
    clientId: checked.clientId ?? `${appName}-${env}-${checked.name}`,
  });
  await c.resolve();

  return c;
}).as(AmqpQueueClient);
