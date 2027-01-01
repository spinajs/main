import { checkOptions } from '@spinajs/configuration';
import type { IQueueConnectionOptions } from '@spinajs/queue';

import { StompQueueClient } from '../../src/connection.js';

/** The entry as `@AutoinjectService('queue.connections')` hands it to the client: checked and with the schema defaults. */
export function connectionOptions(entry: Omit<IQueueConnectionOptions, 'service'>): IQueueConnectionOptions {
  return checkOptions(StompQueueClient, { service: 'StompQueueClient', ...entry });
}
