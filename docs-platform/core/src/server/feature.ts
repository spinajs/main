import type { McpServer } from '@modelcontextprotocol/server';

import type { DocsStore, IndexInfo } from '../store/types.ts';
import type { Citations } from './citations.ts';

export interface OutputLimits {
  maxChars: number;
}

// 40,000 chars stays under Claude Code's 50,000-char persist-to-file threshold (~10k tokens).
export const DEFAULT_OUTPUT_LIMITS: OutputLimits = { maxChars: 40_000 };

export interface DocsFeatureContext {
  store: DocsStore;
  info: IndexInfo;
  limits: OutputLimits;
  citations: Citations;
}

/** Hosts extend the context (Worker env and request, local logger) and register features for it. */
export interface DocsFeature<Context extends DocsFeatureContext = DocsFeatureContext> {
  readonly name: string;
  register(server: McpServer, context: Context): void;
}
