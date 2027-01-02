import 'mocha';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * A process like `spinajs authn:mfa-reset`: the cli resolves only the command it runs and boots nothing else. Its own
 * process, because the other suites already brought an Orm up in this one. With CLI_MIGRATE set, a migrate-up run in a
 * container of its own goes first, on the same database file.
 */
const CLI_PROCESS = `
  const { createTestApp } = await import('@spinajs/testing');
  const { Orm, PendingMigrationsException } = await import('@spinajs/orm');
  const { migrateTestDatabase } = await import('@spinajs/orm/testing');
  await import('@spinajs/orm-sqlite');
  const { IdentityStore } = await import('@spinajs/authn/contracts');
  const { FakeIdentityStore } = await import('@spinajs/authn-testing');
  // DbMfaStore, and the other DB defaults of authn-orm.
  await import('@spinajs/authn-orm');
  const { MfaReset } = await import('./lib/index.js');
  const app = await createTestApp({
    config: {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: process.env.CLI_DB, Name: 'sqlite' }] },
    },
    // A memory IdentityStore: only the MFA side of the graph needs the database.
    register: (c) => c.register(FakeIdentityStore).as(IdentityStore),
  });
  if (process.env.CLI_MIGRATE) {
    const { orm: tool } = await migrateTestDatabase(app.container.child());
    await tool.dispose();
  }
  const orm = () => app.container.get(Orm) !== undefined;
  let result;
  try {
    await app.resolve(MfaReset);
    result = { orm: orm() };
  } catch (err) {
    result = { orm: orm(), pending: err instanceof PendingMigrationsException, message: err.message };
  }
  await app.dispose();
  console.log(JSON.stringify(result));
  process.exit(0);
`;

interface ICliResult {
  orm: boolean;
  pending?: boolean;
  message?: string;
}

function cliProcess(db: string, migrate: boolean): ICliResult {
  const env: NodeJS.ProcessEnv = { ...process.env, CLI_DB: db };
  delete env.NODE_OPTIONS;
  delete env.CLI_MIGRATE;
  if (migrate) {
    env.CLI_MIGRATE = '1';
  }

  const r = spawnSync(process.execPath, ['--input-type=module', '-e', CLI_PROCESS], { cwd: PKG_ROOT, encoding: 'utf8', env });
  assert.strictEqual(r.status, 0, r.stderr);
  const out = r.stdout.trim().split(/\r?\n/);
  return JSON.parse(out[out.length - 1]) as ICliResult;
}

describe('authn:mfa-reset boots the Orm through the services it injects', function () {
  this.timeout(120000);

  let dir = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(join(os.tmpdir(), 'spinajs-authn-totp-cli-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('resolving MfaReset refuses an unmigrated database and names migrate-up', () => {
    const result = cliProcess(join(dir, 'cli.sqlite'), false);

    assert.strictEqual(result.pending, true, result.message);
    assert.ok(result.message?.includes('npx spinajs migrate-up'), result.message);
    assert.strictEqual(result.orm, false);
  });

  it('resolving MfaReset after migrate-up brings the Orm up', () => {
    const result = cliProcess(join(dir, 'cli.sqlite'), true);

    assert.strictEqual(result.message, undefined);
    assert.strictEqual(result.orm, true);
  });
});
