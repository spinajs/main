import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), '../..');

/** What `spinajs <command>` has done before it imports the command: the Configuration is resolved, and no bootstrapper ran. */
const CLI_START = `
  const { DI } = await import('@spinajs/di');
  const { Configuration } = await import('@spinajs/configuration');
  const { configurationOf } = await import('@spinajs/testing');
  DI.register(configurationOf(JSON.parse(process.env.CLI_CONFIG), 'development')).as(Configuration);
  await DI.resolve(Configuration);
`;

/** Runs `script` on the built package in a process of its own, which has loaded nothing of it yet, and gives the `result` the script sets. */
export function cliProcess<T>(config: Record<string, unknown>, script: string): T {
  const source = `${CLI_START}\n  let result;\n${script}\n  console.log(JSON.stringify(result));\n  process.exit(0);`;
  const env: NodeJS.ProcessEnv = { ...process.env, CLI_CONFIG: JSON.stringify(config) };
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', source], { cwd: PKG_ROOT, encoding: 'utf8', env });
  expect(r.status, r.stderr).to.eq(0);
  const out = r.stdout.trim().split(/\r?\n/);
  return JSON.parse(out[out.length - 1]) as T;
}
