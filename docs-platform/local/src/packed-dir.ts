import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { PackedFileSource } from '@docs-platform/core/pack';

const FILE_NAME = /^[\w.-]+\.json$/;

export function packedDirSource(dir: string): PackedFileSource {
  return async (path) => {
    if (!FILE_NAME.test(path) || path.startsWith('.')) throw new Error(`Invalid packed file name "${path}"`);
    return readFile(join(dir, path), 'utf8');
  };
}
