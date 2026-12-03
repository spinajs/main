import { coreFeatures, type DocsFeature } from '@docs-platform/core/server';

import type { LocalFeatureContext } from './context.ts';

export const localFeatures: readonly DocsFeature<LocalFeatureContext>[] = [
  ...coreFeatures,
];
