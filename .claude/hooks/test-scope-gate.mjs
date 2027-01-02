// Enforces the "Tests" rules of CLAUDE.md for every agent: refuses a test or lint run of the whole repository, and a
// mocha call that names one file but runs the whole suite. FULL_RUN=1 before the command lets a full run through.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEPARATOR = /^(?:&&?|\|\|?|;|\n|\(|\))$/;
const PREFIX = /^(?:\w+=.*|rtk|proxy|time|do|then|else|\{)$/;

/** Words and separators of a command line; quoted text stays in one word. */
function tokens(command) {
  const code = command.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, '$3');
  const found = code.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s;&|()"'])+|&&|\|\||[;&|()\n]/g) ?? [];
  return found.map((token) => (SEPARATOR.test(token) ? token : token.replace(/["']/g, '')));
}

/** Each simple command with the directory that it runs in. */
function* commands(line, cwd) {
  const outer = [];
  let dir = cwd;
  let words = [];
  for (const token of [...tokens(line), '\n']) {
    if (!SEPARATOR.test(token)) {
      words.push(token);
      continue;
    }
    while (words.length && PREFIX.test(words[0])) words.shift();
    if (/^(?:cd|Set-Location)$/i.test(words[0])) dir = resolve(dir, (words[1] ?? '').replace(/^\/([a-z])(?=\/)/i, '$1:'));
    else if (words.length) yield { words, dir };
    words = [];
    if (token === '(') outer.push(dir);
    if (token === ')') dir = outer.pop() ?? dir;
  }
}

const isRoot = (dir) => existsSync(join(dir, 'packages'));

function hasSpecGlob(dir) {
  const file = join(dir, '.mocharc.json');
  return existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).spec !== undefined;
}

function reason({ words, dir }) {
  const line = words.join(' ');
  const tests = /^(?:npm (?:test|t|run test)|node \S*test-all\.mjs)(?: |$)/.test(line);
  if (tests && isRoot(dir) && !/ (?:-w|--workspace|--only)\b/.test(line)) {
    return 'This runs the tests of every package. Run one test file, or the suite of the package you changed: `cd packages/<name> && npm test`. CI tests the rest. Only on the last branch of a stack: put FULL_RUN=1 before the command.';
  }
  const lint = /^(?:npm run lint|node \S*scripts[\\/]lint\.mjs)(?: |$)/.exec(line);
  if (lint && isRoot(dir) && !/(?:^| )[^- ]/.test(line.slice(lint[0].length))) {
    return 'This lints the whole repository. Name what you changed: `npm run lint -- packages/<name>`. Only on the last branch of a stack: put FULL_RUN=1 before the command.';
  }
  const mocha = words.slice(0, 3).some((word) => /(?:^|[\\/])(?:ts-)?mocha(?:\.js)?$/.test(word));
  const namesFile = words.some((word) => /\.test\.[cm]?[jt]s$/.test(word) && !word.includes('*'));
  // A variable may hold --no-config.
  const narrowed = words.some((word) => /^(?:--no-config|--config(?:=.*)?|--f?grep(?:=.*)?|-g|-f|\$.*)$/.test(word));
  if (mocha && namesFile && !narrowed && hasSpecGlob(dir)) {
    return 'The `spec` glob in .mocharc.json of this package adds every test file to the one you named. Run `npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --bail`.';
  }
  return undefined;
}

/** Why the command may not run, or `undefined` when it may. */
export function denial(command, cwd) {
  if (/\bFULL_RUN\s*=\s*['"]?1/.test(command)) return undefined;
  for (const one of commands(command, cwd)) {
    const text = reason(one);
    if (text) return text;
  }
  return undefined;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
  const text = denial(String(input.tool_input?.command ?? ''), input.cwd ?? process.cwd());
  if (text) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text } }));
}
