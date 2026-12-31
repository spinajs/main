import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'mocha';

import ormCli from '../../src/config/authz-orm-cli.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The built files run in their own process: this one already holds the src copy of the package, and
// its once.ts guard refuses a second copy.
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

const MODELS_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = process.argv[1];
for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) await import(pathToFileURL(join(dir, f)).href);
console.log(JSON.stringify((DI.getRegisteredTypes('__models__') ?? []).map((m) => m.name)));
`;

// Runs one command whose ORM lookup records the models registered at that moment and then fails, which ends the command.
const MODELS_AT_ORM_BOOT = `
import { DI } from '@spinajs/di';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [dir, file, cls, args] = process.argv.slice(1);
const Command = (await import(pathToFileURL(join(dir, file)).href))[cls];
const cmd = new Command();
let seen = null;
cmd.Container = { resolve: async () => { seen = (DI.getRegisteredTypes('__models__') ?? []).map((m) => m.name); throw new Error('no orm here'); } };
await cmd.execute(...JSON.parse(args));
process.exitCode = 0;
console.log(JSON.stringify(seen));
`;

// The configuration has no files, so the value can only come from the schema.
const DOMAIN_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { pathToFileURL } from 'node:url';
await import(pathToFileURL(process.argv[1]).href);
class NoFiles extends FrameworkConfiguration {
  loadSources() { this.Sources = []; }
}
DI.register(NoFiles).as(Configuration);
console.log(JSON.stringify((await DI.resolve(Configuration)).get('authz.orm.domain') ?? null));
`;

describe('authz-orm cli discovery', function () {
  this.timeout(30000);

  it('adds lib/cli/commands of @spinajs/authz-orm to system.dirs.cli', () => {
    const dirs = ormCli.system.dirs.cli;
    expect(dirs).to.have.length(2);
    for (const d of dirs) expect(d.split(/[\\/]/).slice(-5)).to.deep.equal(['@spinajs', 'authz-orm', 'lib', 'cli', 'commands']);
  });

  it('finds exactly the five commands: the first export of every built file is a command', () => {
    const dir = join(PKG_ROOT, 'lib', 'cli', 'commands');
    expect(existsSync(dir)).to.equal(true);
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', FIRST_EXPORTS, dir], { cwd: PKG_ROOT, encoding: 'utf8' });
    const commands = JSON.parse(stdout.trim().split('\n').pop()!) as Record<string, string | null>;
    for (const [f, nameAndArgs] of Object.entries(commands)) expect(nameAndArgs, f).to.be.a('string');
    expect(Object.values(commands).map((n) => n!.split(' ')[0]).sort()).to.deep.equal(['authz:ancestors-rebuild', 'authz:ancestors-verify', 'authz:audit-unattended', 'authz:compile', 'authz:rls']);
  });

  // Every spinajs run imports these files, and migrate-up then checks a table for each model they register.
  it('registers no model by importing the command files', () => {
    const dir = join(PKG_ROOT, 'lib', 'cli', 'commands');
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', MODELS_AFTER_IMPORT, dir], { cwd: PKG_ROOT, encoding: 'utf8' });
    expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null')).to.deep.equal([]);
  });

  it('reads the schema default of authz.orm.domain when only the command file is loaded', () => {
    const file = join(PKG_ROOT, 'lib', 'cli', 'commands', 'compile.js');
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', DOMAIN_AFTER_IMPORT, file], { cwd: PKG_ROOT, encoding: 'utf8' });
    expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null')).to.equal('root');
  });

  describe('a command imports the models it runs on before it boots the ORM', () => {
    const modelsAtOrmBoot = (file: string, cls: string, args: unknown[]): string[] => {
      const dir = join(PKG_ROOT, 'lib', 'cli', 'commands');
      const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', MODELS_AT_ORM_BOOT, dir, file, cls, JSON.stringify(args)], { cwd: PKG_ROOT, encoding: 'utf8' });
      return JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null') as string[];
    };

    it('authz:ancestors-rebuild and authz:ancestors-verify: AncestorRecord', () => {
      expect(modelsAtOrmBoot('ancestors-rebuild.js', 'AncestorsRebuildCommand', [undefined, {}])).to.include('AncestorRecord');
      expect(modelsAtOrmBoot('ancestors-verify.js', 'AncestorsVerifyCommand', [])).to.include('AncestorRecord');
    });

    it('authz:compile: PolicyVersionRecord with --record only', () => {
      expect(modelsAtOrmBoot('compile.js', 'CompileCommand', [{ record: true }])).to.include('PolicyVersionRecord');
      expect(modelsAtOrmBoot('compile.js', 'CompileCommand', [{}])).to.deep.equal([]);
    });
  });
});
