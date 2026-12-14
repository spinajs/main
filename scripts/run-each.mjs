/**
 * Runs a package's test runs one after another, every one of them even after a failure, and exits 1 naming the runs
 * that failed. `a && b` stops at the first red run and hides whatever the later runs would have found.
 *
 *   node ../../scripts/run-each.mjs ts-mocha -p tsconfig.json --- ts-mocha -p tsconfig.json --config .mocharc.x.json --
 *
 * The commands are plain arguments, not quoted strings, so a `**` stays visible to scripts/test-globs.mjs.
 */
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const USAGE = 'usage: run-each.mjs <command> [--- <command>]... -- [arguments for every command]; a command may not contain --';

// npm appends the arguments of `npm test -- --grep x` to the script, so they land after the script's closing `--`.
export function parseArgs(argv) {
  const end = argv.indexOf('--');
  if (end < 0) throw new Error(`${USAGE}\nthe script must end with --, or the arguments of npm test -- <args> join only the last command`);
  const commands = [[]];
  for (const token of argv.slice(0, end)) {
    if (token === '---') commands.push([]);
    else commands.at(-1).push(token);
  }
  const extra = argv.slice(end + 1);
  // A `---` after the first `--` means a command held a `--` of its own and the commands after it became arguments.
  if (commands.some((c) => c.length === 0) || extra.includes('---')) throw new Error(USAGE);
  return { commands, extra };
}

const PLAIN = /^[\w@+=:,./-]+$/;

/** The calling shell already removed its quotes; quote again, or a glob meant for mocha is expanded by `sh` here. */
export function shellQuote(arg, platform = process.platform) {
  if (PLAIN.test(arg)) return arg;
  if (platform === 'win32') {
    // cmd.exe toggles its quoting on every `"`, escaped or not, and expands %NAME% even inside quotes.
    if (/["%]/.test(arg)) throw new Error(`run-each: cannot pass ${arg} through cmd.exe (it holds " or %)`);
    // The program's own argv parser reads backslashes before the closing quote as escapes.
    return `"${arg.replace(/(\\+)$/, '$1$1')}"`;
  }
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function reason(result) {
  if (result.error) return result.error.message;
  if (result.signal) return `signal ${result.signal}`;
  return `exit ${result.status}`;
}

export function runEach(commands, extra = [], spawn = spawnSync, platform = process.platform) {
  const lines = commands.map((command) => [...command, ...extra].map((a) => shellQuote(a, platform)).join(' '));
  const failed = [];
  for (const line of lines) {
    const result = spawn(line, { shell: true, stdio: 'inherit' });
    if (result.status !== 0) failed.push(`${line} (${reason(result)})`);
  }
  return failed;
}

function main() {
  let parsed;
  let failed;
  try {
    parsed = parseArgs(process.argv.slice(2));
    failed = runEach(parsed.commands, parsed.extra);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
    return;
  }
  if (failed.length > 0) {
    console.error(`run-each: ${failed.length} of ${parsed.commands.length} runs failed:\n${failed.map((f) => `  ${f}`).join('\n')}`);
    process.exitCode = 1;
  }
}

// Through a symlink or a junction argv[1] is the link, and a plain comparison would exit 0 having run nothing.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) main();
