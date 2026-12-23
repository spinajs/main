import { DI } from '@spinajs/di';
import { IQueueConnectionOptions } from '@spinajs/queue';
import { StompQueueClient } from './connection.js';
import { checkOptions, Configuration } from '@spinajs/configuration';
import { InvalidOperation } from '@spinajs/exceptions';

export function defaultClientId(options: IQueueConnectionOptions, appName: string, env: string): string {
  return options.clientId ?? `${appName}-${env}-${options.name}`;
}

/**
 * Create factory func that sets client-id to connection by app name.
 * We cannot have two connection with same ID, so unless the connection sets its own
 * `clientId` we take app-name with APP_ENV and then name from options.
 *
 * This way we can have same  config/connections for shared across multipel apps
 *
 */
DI.register(async (container, options: IQueueConnectionOptions) => {
  const cfg = container.get(Configuration);

  if (!cfg) {
    throw new InvalidOperation('Configuration service is not available, cannot resolve STOMP queue connection');
  }

  const appName = cfg.get<string>('app.name', 'no-app');
  const env = cfg.get<string>('process.env.APP_ENV', 'development');

  // an entry of queue.connections is checked already, one given to DI.resolve() is not
  const checked = checkOptions(StompQueueClient, options);
  const c = new StompQueueClient({
    ...checked,
    clientId: defaultClientId(checked, appName, env),
  });
  // The container learns of the client only when this returns, so its dispose() cannot reach a client still connecting.
  const disposeOnShutdown = (): void => void c.dispose();
  container.once('di.dispose', disposeOnShutdown);
  try {
    await c.resolve();
  } finally {
    container.off('di.dispose', disposeOnShutdown);
  }

  return c;
}).as(StompQueueClient);
