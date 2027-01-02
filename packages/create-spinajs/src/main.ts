import { relative } from 'node:path';
import { HELP_TEXT, parseCliArgs } from './args.js';
import type { ParsedArgs } from './args.js';
import { UsageError, usesDatabase } from './options.js';
import type { CreateOptions } from './options.js';
import { initGit, install, spawnRunner } from './post.js';
import type { Runner } from './post.js';
import { NODE_FLOOR, ownVersion, supportsNode } from './package-json.js';
import { readlineAsker, resolveOptions } from './prompts.js';
import type { Asker } from './prompts.js';
import { PM_COMMANDS, scaffold } from './scaffold.js';

export interface Io {
  out(text: string): void;
  err(text: string): void;
  interactive: boolean;
  env: NodeJS.ProcessEnv;
  asker(): Asker;
  runner: Runner;
}

export const isCi = (env: NodeJS.ProcessEnv): boolean => {
  const ci = env.CI?.toLowerCase();
  return ci !== undefined && ci !== '' && ci !== '0' && ci !== 'false';
};

export const processIo = (): Io => ({
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
  interactive: process.stdin.isTTY === true && !isCi(process.env),
  env: process.env,
  asker: () => readlineAsker(),
  runner: spawnRunner,
});

export function nextSteps(options: CreateOptions, dir: string, installed: boolean): string {
  const pm = PM_COMMANDS[options.pm];
  const lines = ['', 'Next steps:', `  cd ${/\s/.test(dir) ? `"${dir}"` : dir}`];
  if (!installed) lines.push(`  ${pm.install}`);
  if (options.db === 'postgres' || options.db === 'mysql') lines.push('  docker compose up -d   start the database');
  lines.push(`  ${pm.run} build      compile and write app.manifest.json`, `  ${pm.run} doctor     check routes, injections and configuration`, `  ${pm.run} test`);
  if (usesDatabase(options.template)) lines.push(`  ${pm.run} migrate    create the tables`);
  lines.push(`  ${pm.run} start      then open http://localhost:3000/health`, '', 'AGENTS.md describes this loop for coding agents.', '');
  return lines.join('\n');
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const usage = (error: unknown, io: Io): number => {
  io.err(`create-spinajs: ${messageOf(error)}\n\n${HELP_TEXT}`);
  return 2;
};

const failure = (error: unknown, io: Io): number => {
  if (error instanceof UsageError) return usage(error, io);
  // readline rejects an open question with an AbortError on Ctrl+C, Ctrl+D or a closed input.
  if (error instanceof Error && error.name === 'AbortError') {
    io.err('Cancelled.\n');
    return 130;
  }
  io.err(`create-spinajs: ${messageOf(error)}\n`);
  return 1;
};

const GIT_NOTES = {
  committed: 'Created a git repository with an initial commit.\n',
  initialized: 'Created a git repository; commit the files yourself (git has no user identity here).\n',
  skipped: 'No git repository created: git is missing or the directory is inside another repository.\n',
  failed: 'No git repository created: git init failed.\n',
};

export async function run(argv: string[], io: Io = processIo()): Promise<number> {
  if (!supportsNode(process.versions.node)) {
    io.err(`create-spinajs needs Node.js ${NODE_FLOOR} or later; this is ${process.version}.\n`);
    return 1;
  }
  let args: ParsedArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    return usage(error, io);
  }
  if (args.help) {
    io.out(HELP_TEXT);
    return 0;
  }
  if (args.version) {
    io.out(`${ownVersion()}\n`);
    return 0;
  }

  const asker = !args.yes && io.interactive ? io.asker() : undefined;
  let options: CreateOptions;
  let root: string;
  try {
    options = await resolveOptions(args, asker, io.env);
    ({ root } = scaffold(options));
  } catch (error) {
    return failure(error, io);
  } finally {
    asker?.close();
  }
  io.out(`Created ${root} from the ${options.template} template.\n`);

  if (options.install && !install(root, options.pm, io.runner)) {
    io.err(`${PM_COMMANDS[options.pm].install} failed. The files are in place: fix the error above and run it again in ${root}.\n`);
    return 1;
  }
  if (options.git) io.out(GIT_NOTES[initGit(root, io.runner)]);
  io.out(nextSteps(options, relative(process.cwd(), root) || '.', options.install));
  return 0;
}
