import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, runEach, shellQuote } from '../run-each.mjs';
import { unquotedGlobs } from '../test-globs.mjs';

const script = fileURLToPath(new URL('../run-each.mjs', import.meta.url));

test('parseArgs splits the commands at --- and takes what follows -- as arguments for every command', () => {
  assert.deepEqual(parseArgs(['ts-mocha', '-p', 'tsconfig.json', '---', 'ts-mocha', '--config', '.mocharc.x.json', '--', '--grep', 'a b']), {
    commands: [
      ['ts-mocha', '-p', 'tsconfig.json'],
      ['ts-mocha', '--config', '.mocharc.x.json'],
    ],
    extra: ['--grep', 'a b'],
  });
  assert.deepEqual(parseArgs(['mocha', '--']), { commands: [['mocha']], extra: [] });
});

test('parseArgs refuses a script without the closing --, and an empty command', () => {
  assert.throws(() => parseArgs(['mocha', '---', 'mocha']), /must end with --/);
  assert.throws(() => parseArgs(['mocha', '---', '--']), /usage/);
  assert.throws(() => parseArgs(['--']), /usage/);
});

test('parseArgs refuses a -- inside a command, which would turn the later commands into extra arguments', () => {
  assert.throws(() => parseArgs(['node', '--test', '--', 'a.mjs', '---', 'mocha', '--']), /may not contain --/);
});

test('shellQuote leaves plain words alone and quotes the rest for the shell of the platform', () => {
  assert.equal(shellQuote('.mocharc.v3-app.json', 'linux'), '.mocharc.v3-app.json');
  assert.equal(shellQuote('test/**/*.test.ts', 'linux'), `'test/**/*.test.ts'`);
  assert.equal(shellQuote("it's", 'linux'), `'it'\\''s'`);
  assert.equal(shellQuote('', 'linux'), `''`);
  assert.equal(shellQuote('test/*.test.ts', 'win32'), '"test/*.test.ts"');
  assert.equal(shellQuote('C:\\Program Files\\', 'win32'), '"C:\\Program Files\\\\"');
  assert.equal(shellQuote('a"&b', 'linux'), `'a"&b'`);
});

test('shellQuote refuses on Windows an argument cmd.exe would not pass through unchanged', () => {
  assert.throws(() => shellQuote('a"&echo X', 'win32'), /cannot pass a"&echo X through cmd\.exe/);
  assert.throws(() => shellQuote('%PATH%', 'win32'), /cannot pass %PATH% through cmd\.exe/);
});

test('runEach runs every command after a failure and names each failed run, a signal or a spawn error included', () => {
  const results = [{ status: 3 }, { status: 0 }, { status: null, signal: 'SIGKILL' }, { status: null, error: new Error('spawn ENOENT') }];
  const lines = [];
  const failed = runEach([['a'], ['b'], ['c'], ['d']], ['--grep', 'x y'], (line) => {
    lines.push(line);
    return results[lines.length - 1];
  });
  assert.deepEqual(
    lines,
    [`a --grep 'x y'`, `b --grep 'x y'`, `c --grep 'x y'`, `d --grep 'x y'`].map((l) => (process.platform === 'win32' ? l.replace(/'/g, '"') : l)),
  );
  assert.equal(failed.length, 3);
  assert.match(failed[0], /^a .*\(exit 3\)$/);
  assert.match(failed[1], /^c .*\(signal SIGKILL\)$/);
  assert.match(failed[2], /^d .*\(spawn ENOENT\)$/);
});

test('runEach starts nothing when one argument cannot be passed', () => {
  const lines = [];
  assert.throws(() => runEach([['a'], ['b', '%X%']], [], (line) => lines.push(line), 'win32'), /cannot pass %X%/);
  assert.deepEqual(lines, []);
});

test('the script runs all commands, forwards the extra arguments to each and exits 1 naming the failed run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spinajs-run-each-'));
  try {
    const echo = join(dir, 'echo.cjs');
    writeFileSync(echo, 'console.log(JSON.stringify(process.argv.slice(2))); process.exit(Number(process.argv[2]));');
    const node = process.execPath;
    const result = spawnSync(node, [script, node, echo, '3', '---', node, echo, '0', '--', '--grep', 'a & b'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.deepEqual(
      result.stdout
        .trim()
        .split(/\r?\n/)
        .map((l) => JSON.parse(l)),
      [
        ['3', '--grep', 'a & b'],
        ['0', '--grep', 'a & b'],
      ],
    );
    assert.match(result.stderr, /1 of 2 runs failed/);
    assert.match(result.stderr, /echo\.cjs.? 3 .*\(exit 3\)/);

    const ok = spawnSync(node, [script, node, echo, '0', '--'], { encoding: 'utf8' });
    assert.equal(ok.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a glob in a run-each script stays where test-globs looks for it', () => {
  assert.deepEqual(unquotedGlobs({ test: 'node ../../scripts/run-each.mjs ts-mocha test/**/*.test.ts --- ts-mocha --config x.json --' }), ['test: test/**/*.test.ts']);
  assert.deepEqual(unquotedGlobs({ test: 'node ../../scripts/run-each.mjs ts-mocha "test/**/*.test.ts" --- ts-mocha --config x.json --' }), []);
});
