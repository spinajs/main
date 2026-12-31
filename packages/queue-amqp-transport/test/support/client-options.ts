import { checkOptions } from '@spinajs/configuration';
import type { IQueueConnectionOptions } from '@spinajs/queue';

import { AmqpQueueClient } from '../../src/connection.js';
import type { IAmqpConnectionOptions } from '../../src/options.js';

/** The options a client built in a test takes: checked, with the defaults a `queue.connections` entry gets. */
export function clientOptions(options: IQueueConnectionOptions): IAmqpConnectionOptions {
  return checkOptions(AmqpQueueClient, options) as IAmqpConnectionOptions;
}
