import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { INDEX_SOURCE, parseIndexGroups } from '@docs-platform/model/index-groups';
import { getEntry } from 'astro:content';
import { z } from 'astro/zod';
import { countPackages, packageAreas } from '../content/package-index.ts';
import { release, repoRoot } from '../navigation/shell.ts';

// The numbers that the product page shows.
const manifest = z.object({ engines: z.object({ node: z.string() }) }).parse(JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8')));

/** The areas of `/packages/`, in the order of `docs/README.md`. */
export const areas = packageAreas(parseIndexGroups((await getEntry('raw', INDEX_SOURCE))?.body ?? ''));

export const packageCount = countPackages(areas);

/** The lowest Node.js major, "22". */
export const nodeMajor = /\d+/.exec(manifest.engines.node)?.[0];

/** The major these docs are for, "4": before its release the packages still have the version before it. */
export const major = /\d+/.exec(release?.label ?? '')?.[0];
