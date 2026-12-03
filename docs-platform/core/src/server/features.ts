import { pageResource } from '../resources/page-resource.ts';
import { getPageTool } from '../tools/get-page.ts';
import { getSectionTool } from '../tools/get-section.ts';
import { listPackagesTool } from '../tools/list-packages.ts';
import { searchDocsTool } from '../tools/search-docs.ts';
import type { DocsFeature } from './feature.ts';

export const coreFeatures: readonly DocsFeature[] = [searchDocsTool, getPageTool, getSectionTool, listPackagesTool, pageResource];
