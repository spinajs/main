import { createExecuteFeature } from '@docs-platform/core/codemode';
import type { DocsFeature } from '@docs-platform/core/server';

import type { LocalFeatureContext } from '../context.ts';
import { ExecuteHost, type ExecuteHostOptions } from './execute-host.ts';

export { executeEnabled, EXECUTE_ENV } from './options.ts';

export interface LocalExecute {
  features: readonly DocsFeature[];
  close(): Promise<void>;
}

export function localExecute(enabled: boolean, options: Partial<ExecuteHostOptions> = {}): LocalExecute {
  if (!enabled) return { features: [], close: () => Promise.resolve() };
  const host = new ExecuteHost(options);
  const feature = createExecuteFeature({ runnerFor: (docs) => host.runnerFor(docs), limits: host.limits });
  return { features: [feature], close: () => host.close() };
}

// localFeatures is a static list shared by the stdio and HTTP servers; whether execute is on is
// decided per process in main, which hands the created features over through the context.
export const executeFeature: DocsFeature<LocalFeatureContext> = {
  name: 'execute',
  register(server, context) {
    for (const feature of context.execute.features) feature.register(server, context);
  },
};
