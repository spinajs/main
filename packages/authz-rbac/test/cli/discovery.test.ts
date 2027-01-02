import { META_COMMAND } from '@spinajs/cli';
import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import 'mocha';

import rbacCli from '../../src/config/rbac-cli.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// A process of its own: this one has registered the models of the src copy already.
const MODELS_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = process.argv[1];
for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) await import(pathToFileURL(join(dir, f)).href);
console.log(JSON.stringify((DI.getRegisteredTypes('__models__') ?? []).map((m) => m.name)));
`;

const STORES_AFTER_PREPARE = `
import { AuthzWriteHandler } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [dir, file, cls] = process.argv.slice(1);
const Command = (await import(pathToFileURL(join(dir, file)).href))[cls];
const cmd = new Command();
cmd.Container = DI.RootContainer;
await cmd.prepare();
console.log(JSON.stringify({
  stores: ['ConfigRoleStore', 'ConfigRuleStore', 'DbAssignmentStore', 'DbLinkStore', 'DbMembershipStore'].filter((n) => DI.RootContainer.hasRegistered(n)),
  handlers: (DI.getRegisteredTypes(AuthzWriteHandler) ?? []).map((t) => t.name).includes('RbacAssignmentHandler'),
}));
`;

// An Orm a CLI hook resolved before the command (`--tenant` with DbTenantRegistry) holds the models registered then.
const PREPARE_AFTER_ORM = `
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [dir, file, cls] = process.argv.slice(1);
const Command = (await import(pathToFileURL(join(dir, file)).href))[cls];
DI.RootContainer.Cache.add(Orm, { Models: [], lateModel() {} });
const cmd = new Command();
cmd.Container = DI.RootContainer;
console.log(JSON.stringify(await cmd.prepare().then(() => null, (e) => ({ name: e.constructor.name, message: e.message }))));
`;

describe('authz cli discovery', function () {
  this.timeout(30000);
  it('adds lib/cli/commands of @spinajs/authz-rbac to system.dirs.cli', () => {
    const dirs = rbacCli.system.dirs.cli;
    expect(dirs).to.have.length(2);
    for (const d of dirs) expect(d.split(/[\\/]/).slice(-5)).to.deep.equal(['@spinajs', 'authz-rbac', 'lib', 'cli', 'commands']);
  });

  it('finds exactly the six commands: the first export of every built file is a command', async () => {
    const dir = join(PKG_ROOT, 'lib', 'cli', 'commands');
    expect(existsSync(dir)).to.equal(true);
    const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
    const names: string[] = [];
    for (const f of files) {
      const first = Object.values(await import(pathToFileURL(join(dir, f)).href))[0] as object;
      const meta = Reflect.getMetadata(META_COMMAND, first) as { nameAndArgs: string } | undefined;
      expect(meta, f).to.not.equal(undefined);
      names.push(meta!.nameAndArgs.split(' ')[0]);
    }
    expect(names.sort()).to.deep.equal(['authz:assign', 'authz:check-config', 'authz:explain', 'authz:membership-rebuild', 'authz:membership-verify', 'authz:revoke']);
  });

  // Every spinajs run imports these files, and migrate-up then checks a table for each model they register.
  it('registers no model by importing the command files', () => {
    const dir = join(PKG_ROOT, 'lib', 'cli', 'commands');
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', MODELS_AFTER_IMPORT, dir], { cwd: PKG_ROOT, encoding: 'utf8' });
    expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null')).to.deep.equal([]);
  });

  it('registers the RBAC stores by name before a command runs', () => {
    const dir = join(PKG_ROOT, 'lib', 'cli', 'commands');
    for (const [file, cls] of [
      ['check-config.js', 'CheckConfigCommand'],
      ['membership-verify.js', 'MembershipVerifyCommand'],
    ]) {
      const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', STORES_AFTER_PREPARE, dir, file, cls], { cwd: PKG_ROOT, encoding: 'utf8' });
      expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null'), file).to.deep.equal({ stores: ['ConfigRoleStore', 'ConfigRuleStore', 'DbAssignmentStore', 'DbLinkStore', 'DbMembershipStore'], handlers: true });
    }
  });

  it('refuses to run on an Orm resolved before the command imported the RBAC records, naming them', () => {
    const dir = join(PKG_ROOT, 'lib', 'cli', 'commands');
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', PREPARE_AFTER_ORM, dir, 'assign.js', 'AssignCommand'], { cwd: PKG_ROOT, encoding: 'utf8' });
    const failed = JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null') as { name: string; message: string } | null;
    expect(failed?.name).to.equal('AuthzConfigError');
    expect(failed?.message).to.contain('AssignmentRecord').and.contain('the Orm was resolved before this command imported them').and.contain('system.cli.imports');
  });
});
