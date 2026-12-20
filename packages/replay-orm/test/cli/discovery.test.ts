import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'mocha';

import replayOrmCli from '../../src/config/replay-orm-cli.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The built files run in their own process: this one already holds the src copy of the package and would register every service twice.
const FIRST_EXPORTS = `
import { META_COMMAND } from '@spinajs/cli';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = process.argv[1];
const out = {};
for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
  const first = Object.values(await import(pathToFileURL(join(dir, f)).href))[0];
  out[f] = Reflect.getMetadata(META_COMMAND, first)?.nameAndArgs ?? null;
}
console.log(JSON.stringify(out));
`;

function isCommandMap(value: unknown): value is Record<string, string | null> {
  return typeof value === 'object' && value !== null && Object.values(value).every((v) => v === null || typeof v === 'string');
}

describe('replay-orm cli discovery', function () {
  this.timeout(30000);

  it('adds lib/cli/commands of @spinajs/replay-orm to system.dirs.cli', () => {
    const dirs = replayOrmCli.system.dirs.cli;
    expect(dirs).to.have.length(2);
    for (const d of dirs) expect(d.split(/[\\/]/).slice(-5)).to.deep.equal(['@spinajs', 'replay-orm', 'lib', 'cli', 'commands']);
  });

  // Under a manifest the Cli lists only the commands of the fragments `spinajs build` took, and it takes none without the field.
  it('declares its manifest fragment, which lists replay', () => {
    const pkg: unknown = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
    expect(pkg).to.have.nested.property('spinajs.manifest', 'lib/manifest.fragment.json');
    const fragment: unknown = JSON.parse(readFileSync(join(PKG_ROOT, 'lib', 'manifest.fragment.json'), 'utf8'));
    expect(fragment).to.have.nested.property('commands[0].name', 'replay');
  });

  it('finds exactly one command: the first export of every built file is a command', () => {
    const dir = join(PKG_ROOT, 'lib', 'cli', 'commands');
    expect(existsSync(dir)).to.equal(true);
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', FIRST_EXPORTS, dir], { cwd: PKG_ROOT, encoding: 'utf8' });
    const commands: unknown = JSON.parse(stdout.trim().split('\n').pop() ?? '{}');
    if (!isCommandMap(commands)) throw new Error(`unexpected output: ${stdout}`);
    expect(Object.values(commands)).to.deep.equal(['replay']);
  });

  // Under a manifest the Cli lists only the commands of the fragments `spinajs build` took, and it takes none without the field.
  it('declares its manifest fragment, which lists replay', () => {
    const pkg: unknown = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
    expect(pkg).to.have.nested.property('spinajs.manifest', 'lib/manifest.fragment.json');
    const fragment: unknown = JSON.parse(readFileSync(join(PKG_ROOT, 'lib', 'manifest.fragment.json'), 'utf8'));
    expect(fragment).to.have.nested.property('commands[0].name', 'replay');
  });
});
