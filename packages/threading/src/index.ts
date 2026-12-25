import { DI } from '@spinajs/di';
import { Log, LOG } from '@spinajs/log-common';
import { KeyedMutex, sleep } from '@spinajs/util';

export * from "./mutex.js";
export * from "./identity.js";

const sections = new KeyedMutex<string>();

/**
 *
 * Creates code critical section - it allows to only one instance
 * of callback executed at once in nodejs current thread. Callers with the same
 * name run one after another, in call order.
 *
 * Basic implementation using promises
 *
 * @param name name of critical section
 * @param callback function to execute
 * @returns callback result; rejects with callback error
 */
export const criticalSection = <T>(name: string, callback: () => Promise<T>): Promise<T> =>
  sections.runExclusive(name, async () => {
    // logger is optional, @spinajs/log may not be loaded
    const log: Log | null = DI.resolve(LOG, ['THREADING']);

    try {
      log?.trace({ section: name }, 'Entering critical section ${section}');
      return await callback();
    } finally {
      log?.trace({ section: name }, 'Leaving critical section ${section}');
    }
  });

/**
 *
 * Rate limit function execution with custom delay
 * Basic implementation using promises
 *
 * @param name name of rate limit, internally it uses critical section to synchronize calls
 * @param callback function to limit executions
 * @param ms delay between calls in miliseconds
 * @returns callback result
 */
export const rateLimit = <T>(name: string, callback: () => T | Promise<T>, ms: number): Promise<T> => {
  return criticalSection(name, () => delay(ms, callback));
};

/**
 * Delay execution of a function for a given duration
 */
export const delay = async <T>(duration: number, callback: () => T | Promise<T>): Promise<T> => {
  await sleep(duration);
  return callback();
};
