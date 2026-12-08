import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * Typed linting keeps a TypeScript program for every package it visits until eslint exits, and all of them together
 * outgrew an 8 GB heap. So each group of packages (by first letter) is linted by its own process, and the first
 * process lints everything those groups leave out: the remaining packages and the files outside `packages/`.
 */
export const LINT_GROUPS = ['[b-n]', '[o-z]'];

/** Arguments of each eslint process; `args` (what `npm run lint` was given) go to every one. */
export function lintCommands(args) {
  const eslint = ['--max-old-space-size=8192', 'node_modules/eslint/bin/eslint.js', ...args];
  // `npm run lint -- packages/x` (every package's own lint script) names its files: one process, as before.
  if (namesFiles(args)) return [eslint];
  return [
    [...eslint, ...LINT_GROUPS.flatMap((g) => ['--ignore-pattern', `packages/${g}*`])],
    ...LINT_GROUPS.map((g) => [...eslint, `packages/${g}*/**`]),
  ];
}

function namesFiles(args) {
  // eslint's own option parser tells a flag's value from a file name; the package exports do not list it.
  const options = createRequire(import.meta.url)('../node_modules/eslint/lib/options.js')();
  return options.parse(['node', 'eslint', ...args])._.length > 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Every group runs even after one fails, so a single run reports all problems.
  for (const command of lintCommands(process.argv.slice(2))) {
    const { status } = spawnSync(process.execPath, command, { stdio: 'inherit' });
    if (status !== 0) process.exitCode ||= status ?? 1;
  }
}
