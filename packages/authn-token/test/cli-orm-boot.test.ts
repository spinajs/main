import 'mocha';
import { expect } from 'chai';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { Orm, PendingMigrationsException } from '@spinajs/orm';
import type { CliCommand } from '@spinajs/cli';
import { IdentityStore } from '@spinajs/authn/contracts';
import { FakeIdentityStore } from '@spinajs/authn-testing';
import type { TestApp } from '@spinajs/testing';

import { createTokenApp } from './v3/app.js';
import { CreateToken } from '../src/cli/CreateToken.js';
import { DeleteToken } from '../src/cli/DeleteToken.js';
import { DeleteExpiredTokens } from '../src/cli/DeleteExpiredTokens.js';
import { AccessToken } from '../src/models/AccessToken.js';

// v3/cli.test.ts resolves the Orm itself; the cli does not, so this one must not. The database is a file, so the
// migrate-up run and the command's boot are separate Orms on one database, as in a deploy.
describe('token cli commands boot the Orm', function () {
  this.timeout(15000);

  const commands: ReadonlyArray<readonly [string, Class<CliCommand>]> = [
    ['authn:token-create', CreateToken],
    ['authn:token-delete', DeleteToken],
    ['authn:token-delete-expired', DeleteExpiredTokens],
  ];
  let dir = '';
  let app: TestApp | undefined;

  const boot = async () => {
    // The commands inject the TokenService, and DbTokenService refuses to build without an IdentityStore.
    const opened = await createTokenApp({ filename: path.join(dir, 'token-cli.sqlite'), register: (container) => void container.register(FakeIdentityStore).as(IdentityStore) });
    app = opened.app;
    return opened;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spinajs-token-cli-'));
  });

  afterEach(async () => {
    await app?.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  for (const [name, command] of commands) {
    it(`resolving ${name} refuses an unmigrated database and names migrate-up`, async () => {
      await boot();

      const refused: unknown = await Promise.resolve()
        .then(() => DI.resolve(command))
        .catch((e: unknown) => e);

      expect(refused).to.be.instanceOf(PendingMigrationsException);
      expect((refused as Error).message).to.match(/npx spinajs migrate-up/);
      expect(DI.get(Orm)).to.be.undefined;
    });

    it(`resolving ${name} after migrate-up brings the Orm up over the migrated tables`, async () => {
      const { db } = await boot();
      const tool = await db.migrate(DI.child());
      await tool.dispose();
      expect(DI.get(Orm), 'the command boots the Orm').to.be.undefined;

      await DI.resolve(command);

      expect(DI.get(Orm)).to.not.be.undefined;
      expect(await AccessToken.query()).to.deep.eq([]);
    });
  }
});
