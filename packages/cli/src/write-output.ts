import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

/** Writes the file of an `--out` option, creating its missing folders, and returns its absolute path. */
export async function writeOutput(path: string, text: string): Promise<string> {
  const out = resolve(path);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, text);
  return out;
}
