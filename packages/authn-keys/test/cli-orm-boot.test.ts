import 'mocha';
import { expect } from 'chai';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { cliProcess } from './support/cli-process.js';

interface ICliResult {
  orm: boolean;
  pending?: boolean;
  message?: string;
}

/** Resolves one command as `spinajs authn:key-list` does: nothing else boots the Orm. */
const resolveCommand = (command: string, db: string, migrate: boolean): ICliResult =>
  cliProcess<ICliResult>(
    {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      cache: { caches: { 'authn-keys': {} } },
      // authn_nonce comes with authn-orm's migration, which this process does not load.
      db: { StrictTableCheck: false, DefaultConnection: 'default', Connections: [{ Driver: 'orm-driver-sqlite', Filename: db, Name: 'default' }] },
    },
    `
  const { Orm, PendingMigrationsException } = await import('@spinajs/orm');
  const { migrateTestDatabase } = await import('@spinajs/orm/testing');
  await import('@spinajs/orm-sqlite');
  await import('./lib/index.js');
  if (${migrate}) await (await migrateTestDatabase(DI.child())).orm.dispose();
  try {
    const command = await DI.resolve((await import('./lib/cli/${command}.js')).${command});
    if ('${command}' === 'ListKeys') await command.execute('service', 'runner-1');
    result = { orm: DI.get(Orm) !== undefined };
  } catch (err) {
    result = { orm: DI.get(Orm) !== undefined, pending: err instanceof PendingMigrationsException, message: err.message };
  }
  await DI.get(Orm)?.dispose();
`,
  );

describe('key cli commands boot the Orm', function () {
  this.timeout(120000);

  let dir = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(join(os.tmpdir(), 'spinajs-keys-cli-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  for (const command of ['AddKey', 'ListKeys', 'RevokeKey']) {
    it(`resolving ${command} refuses an unmigrated database and names migrate-up`, () => {
      const result = resolveCommand(command, join(dir, 'keys.sqlite'), false);

      expect(result.pending, result.message).to.eq(true);
      expect(result.message).to.contain('npx spinajs migrate-up');
      expect(result.orm).to.eq(false);
    });

    it(`resolving ${command} after migrate-up brings the Orm up`, () => {
      const result = resolveCommand(command, join(dir, 'keys.sqlite'), true);

      expect(result.message).to.eq(undefined);
      expect(result.orm).to.eq(true);
    });
  }
});
