import type { ActionHook } from '@spinajs/hooks';

import type { CoreOptions } from '../behaviour/harness.js';
import { useCoreApp } from '../support/core-app.js';
import type { CoreApp } from '../support/core-app.js';

/** Starts the services of the harness with `hooks`, in this order. */
export function useHooked(): (hooks: readonly ActionHook[], opts?: CoreOptions) => Promise<CoreApp> {
  const start = useCoreApp();
  return (hooks, opts = {}) => start({ hooks, ...opts });
}
