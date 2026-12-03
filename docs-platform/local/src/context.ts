import { DEFAULT_OUTPUT_LIMITS, type Citations, type DocsFeatureContext } from '@docs-platform/core/server';
import type { LiveDocs } from '@docs-platform/core/store';

import type { LocalExecute } from './execute/index.ts';
import type { Logger } from './log.ts';

export interface LocalFeatureContext extends DocsFeatureContext {
  readonly log: Logger;
  readonly repoRoot: string;
  readonly execute: LocalExecute;
}

export function createLocalContext(live: LiveDocs, citations: Citations, log: Logger, repoRoot: string, execute: LocalExecute): LocalFeatureContext {
  return { store: live.store, info: live.info, limits: DEFAULT_OUTPUT_LIMITS, citations, log, repoRoot, execute };
}
