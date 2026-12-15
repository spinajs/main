import 'mocha';
import { expect } from 'chai';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';

import '../src/index.js';
import { SRC_MIGRATION_DIRS } from './support/migrations.js';
import { seedTenant } from './support/tenants.js';

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const CLI = join(ROOT, 'packages', 'cli', 'lib', 'cli.js');
// Below the workspace's node_modules: a module written there resolves @spinajs/* as an application's does, and git ignores it.
const SCRATCH = join(ROOT, 'node_modules', '.cache');
const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

const dbOf = (database: string) => ({ DefaultConnection: 'sqlite', StrictTableCheck: false, MigrationCheck: 'off', Connections: [{ Driver: 'orm-driver-sqlite', Filename: database, Name: 'sqlite' }], Aliases: { tenancy: 'sqlite' } });
const TENANCY = { registry: 'DbTenantRegistry', registryCacheMs: 0 };

// The command touches no model: nothing in the process resolves the Orm before the --tenant hook asks the registry.
const WHOAMI = `import { CliCommand, Command } from '@spinajs/cli';
import { currentTenant } from '@spinajs/tenancy';

export class WhoamiCommand extends CliCommand {
  async execute() {
    console.log('inside tenant ' + (currentTenant()?.id ?? '-'));
  }
}
Command('probe:whoami', 'Prints the tenant the command runs in')(WhoamiCommand);
`;

// One registry call per process: a second call would find the Orm resolved by the first.
const FIND = `import { CliCommand, Command } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { DbTenantRegistry } from '@spinajs/tenancy-orm';

export class FindCommand extends CliCommand {
  async execute() {
    const registry = await DI.resolve(DbTenantRegistry);
    console.log('by slug ' + ((await registry.find({ slug: 'acme' }))?.id ?? '-'));
  }
}
Command('probe:find', 'Finds a tenant by slug')(FindCommand);
`;

const LIST = `import { CliCommand, Command } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { DbTenantRegistry } from '@spinajs/tenancy-orm';

export class ListCommand extends CliCommand {
  async execute() {
    const ids = [];
    for await (const record of (await DI.resolve(DbTenantRegistry)).list({ states: ['active'] })) ids.push(record.id);
    console.log('active ' + ids.join(','));
  }
}
Command('probe:list', 'Lists the active tenants')(ListCommand);
`;

// byDomain is protected: the probe reaches it through a subclass, past the resolve that find does first.
const DOMAIN = `import { CliCommand, Command } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { DbTenantRegistry } from '@spinajs/tenancy-orm';

class DomainProbe extends DbTenantRegistry {
  lookup(domain) {
    return this.byDomain(domain);
  }
}

export class DomainCommand extends CliCommand {
  async execute() {
    console.log('by domain ' + ((await (await DI.resolve(DomainProbe)).lookup('acme.example'))?.id ?? '-'));
  }
}
Command('probe:domain', 'Finds a tenant by domain')(DomainCommand);
`;

// The extension point of the docs: a subclass whose byDomain queries TenantModel and resolves nothing itself.
const OVERRIDE = `import { CliCommand, Command } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { DbTenantRegistry, TenantModel, toTenantRecord } from '@spinajs/tenancy-orm';

class OwnDomains extends DbTenantRegistry {
  async byDomain(domain) {
    const row = await TenantModel.query().whereInSet('domains', [domain]).first();
    return row ? toTenantRecord(row) : undefined;
  }
}

export class OverrideCommand extends CliCommand {
  async execute() {
    console.log('by own domain ' + ((await (await DI.resolve(OwnDomains)).find({ domain: 'acme.example' }))?.id ?? '-'));
  }
}
Command('probe:override', 'Finds a tenant through a subclass of the registry')(OverrideCommand);
`;

const configOf = (database: string, cli: string): string => `export default ${JSON.stringify({ logger: SILENT, db: dbOf(database), tenancy: TENANCY, system: { dirs: { cli: [cli] } } })};
import '@spinajs/orm-sqlite';
import '@spinajs/tenancy-orm';
`;

describe('--tenant over DbTenantRegistry in a real spinajs process', function () {
  this.timeout(300_000);
  let app: string | undefined;

  const spinajs = (...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { cwd: app, timeout: 240_000, env: { ...process.env, WORKSPACE_ROOT_PATH: ROOT } });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });

  before(async () => {
    mkdirSync(SCRATCH, { recursive: true });
    app = mkdtempSync(join(SCRATCH, 'tenancy-orm-registry-cli-'));
    const database = join(app, 'app.sqlite');
    const cliDir = join(app, 'cli');
    mkdirSync(join(app, 'config'));
    mkdirSync(cliDir);
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'tenancy-orm-registry-cli-app', version: '0.0.0', type: 'module' }));
    writeFileSync(join(cliDir, 'whoami.js'), WHOAMI);
    writeFileSync(join(cliDir, 'find.js'), FIND);
    writeFileSync(join(cliDir, 'list.js'), LIST);
    writeFileSync(join(cliDir, 'domain.js'), DOMAIN);
    writeFileSync(join(cliDir, 'override.js'), OVERRIDE);
    writeFileSync(join(app, 'config', 'app.js'), configOf(database, cliDir));

    const booted = await createTestApp({ config: { logger: SILENT, system: { dirs: SRC_MIGRATION_DIRS }, db: dbOf(database), tenancy: TENANCY } });
    try {
      await migrateTestDatabase(booted.container);
      await seedTenant({ id: 'acme', domains: ['acme.example'] });
      await seedTenant({ id: 'globex', state: 'suspended' });
    } finally {
      await booted.dispose();
    }
  });

  after(() => {
    if (app !== undefined) rmSync(app, { recursive: true, force: true });
  });

  it('runs the command inside an active tenant', async () => {
    const run = await spinajs('probe:whoami', '--tenant', 'acme');
    expect(run.status, run.stderr || run.stdout).to.eq(0);
    expect(run.stdout).to.include('inside tenant acme');
  });

  it('refuses a suspended tenant and one the table does not hold, by what the table says', async () => {
    const suspended = await spinajs('probe:whoami', '--tenant', 'globex');
    expect(suspended.status).to.not.eq(0);
    expect(suspended.stdout + suspended.stderr).to.include('tenant "globex" is suspended');

    const unknown = await spinajs('probe:whoami', '--tenant', 'initech');
    expect(unknown.status).to.not.eq(0);
    expect(unknown.stdout + unknown.stderr).to.include('no such tenant');
  });

  it('finds a tenant by slug in a command that resolved nothing before', async () => {
    const run = await spinajs('probe:find');
    expect(run.status, run.stderr || run.stdout).to.eq(0);
    expect(run.stdout).to.include('by slug acme');
  });

  it('lists the tenants in a command that resolved nothing before', async () => {
    const run = await spinajs('probe:list');
    expect(run.status, run.stderr || run.stdout).to.eq(0);
    expect(run.stdout).to.include('active acme\n');
  });

  it('finds a tenant by domain in a command that resolved nothing before', async () => {
    const run = await spinajs('probe:domain');
    expect(run.status, run.stderr || run.stdout).to.eq(0);
    expect(run.stdout).to.include('by domain acme');
  });

  it('finds a tenant through a subclass whose byDomain resolves nothing itself', async () => {
    const run = await spinajs('probe:override');
    expect(run.status, run.stderr || run.stdout).to.eq(0);
    expect(run.stdout).to.include('by own domain acme');
  });
});
