import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Links to untracked files would 404 on GitHub even when they exist on the machine that builds. */
export async function listTrackedPaths(repoRoot: string): Promise<Set<string>> {
  const { stdout } = await run('git', ['ls-files', '-z'], { cwd: repoRoot, maxBuffer: 256 * 1024 * 1024 });
  const paths = new Set<string>();
  for (const file of stdout.split('\0')) {
    if (file === '') continue;
    paths.add(file);
    for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1)) paths.add(file.slice(0, at));
  }
  return paths;
}
