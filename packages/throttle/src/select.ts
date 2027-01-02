import type { INamedServiceOptions } from '@spinajs/configuration';

import type { ThrottleStore } from './store.js';

/**
 * How every user of a store picks it: `@AutoinjectNamedService('throttle.service', ThrottleStore, THROTTLE_STORE)`.
 * With the key unset, the only registered store besides the memory one wins, so importing a shared store is enough.
 * Several of them stop the start: silently counting in memory would give each process a limit of its own.
 */
export const THROTTLE_STORE = {
  default: (registered: readonly string[]) => {
    if (registered.length === 1) return registered[0];
    const others = registered.filter((name) => name !== 'MemoryThrottleStore');
    return others.length === 1 ? others[0] : undefined;
  },
} satisfies INamedServiceOptions<ThrottleStore>;
