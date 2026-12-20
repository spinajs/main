import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'mocha';

import replayCli from '../../src/config/authz-replay-cli.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const COMMANDS = join(PKG_ROOT, 'lib', 'cli', 'commands');

// The built files run in their own process: this one already holds the src copy of the package.
const COMMAND_NAMES = `
import { META_COMMAND } from '@spinajs/cli';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = process.argv[1];
const names = [];
for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
  const first = Object.values(await import(pathToFileURL(join(dir, f)).href))[0];
  names.push(Reflect.getMetadata(META_COMMAND, first)?.nameAndArgs ?? 'no command in ' + f);
}
console.log('commands: ' + names.sort().join(' | '));
`;

const MODELS_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = process.argv[1];
for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) await import(pathToFileURL(join(dir, f)).href);
console.log(JSON.stringify((DI.getRegisteredTypes('__models__') ?? []).map((m) => m.name)));
`;

// Runs the command with a container whose first lookup records the type asked for and the models registered, then fails.
const MODELS_AT_ORM_BOOT = `
import { DI } from '@spinajs/di';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = process.argv[1];
const { AuthzReplayCommand } = await import(pathToFileURL(join(dir, 'replay.js')).href);
const cmd = new AuthzReplayCommand();
let seen = null;
cmd.Container = { resolve: async (type) => { seen ??= { first: type.name, models: (DI.getRegisteredTypes('__models__') ?? []).map((m) => m.name) }; throw new Error('no orm here'); } };
await cmd.execute('0190a4b2-0000-7000-8000-000000000000', {});
process.exitCode = 0;
console.log(JSON.stringify(seen));
`;

const lastJson = (stdout: string): unknown => JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null');

describe('authz-replay cli discovery', function () {
  this.timeout(30000);

  it('adds lib/cli/commands of @spinajs/authz-replay to system.dirs.cli', () => {
    const dirs = replayCli.system.dirs.cli;
    expect(dirs).to.have.length(2);
    for (const d of dirs) expect(d.split(/[\\/]/).slice(-5)).to.deep.equal(['@spinajs', 'authz-replay', 'lib', 'cli', 'commands']);
  });

  it('finds exactly authz:replay: the first export of every built file is a command', () => {
    expect(existsSync(COMMANDS)).to.equal(true);
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', COMMAND_NAMES, COMMANDS], { cwd: PKG_ROOT, encoding: 'utf8' });
    expect(stdout.split('\n').filter((l) => l.startsWith('commands: '))).to.deep.equal(['commands: authz:replay']);
  });

  // Under a manifest the Cli lists only the commands of the fragments `spinajs build` took, and it takes none without the field.
  it('declares its manifest fragment, which lists authz:replay', () => {
    const pkg: unknown = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
    expect(pkg).to.have.nested.property('spinajs.manifest', 'lib/manifest.fragment.json');
    const fragment: unknown = JSON.parse(readFileSync(join(PKG_ROOT, 'lib', 'manifest.fragment.json'), 'utf8'));
    expect(fragment).to.have.nested.property('commands[0].name', 'authz:replay');
  });

  // Every spinajs run imports these files, and migrate-up then checks a table for each model they register.
  it('registers no model by importing the command files', () => {
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', MODELS_AFTER_IMPORT, COMMANDS], { cwd: PKG_ROOT, encoding: 'utf8' });
    expect(lastJson(stdout)).to.deep.equal([]);
  });

  // resolveMigrationTool() asks for the guard first: the Orm is booted as a migration tool's, not as an application's.
  it('authz:replay registers the decision log model before it boots the ORM', () => {
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', MODELS_AT_ORM_BOOT, COMMANDS], { cwd: PKG_ROOT, encoding: 'utf8' });
    const seen = lastJson(stdout);
    expect(seen).to.have.property('first', 'OrmMigrationGuard');
    expect(seen).to.have.property('models').that.includes('AuthzDecisionLogEntry');
  });
});
