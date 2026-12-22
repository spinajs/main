import { checkOptions } from '@spinajs/configuration';
import { DI, type Class } from '@spinajs/di';
import type { IQueueConnectionOptions } from '@spinajs/queue';
import type { SqsQueueClient } from '../../src/index.js';

/** Builds a client as `queue.connections` does: the entry is checked against the options schema of `type` first. */
export function resolveSqsClient<T extends SqsQueueClient>(type: Class<T>, entry: Omit<IQueueConnectionOptions, 'service'>): Promise<T> {
  return DI.resolve<T>(type, [checkOptions(type, { service: type.name, ...entry })]) as Promise<T>;
}
