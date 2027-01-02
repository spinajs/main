import 'mocha';
import { expect } from 'chai';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DI } from '@spinajs/di';
import { Migration, Orm, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { IdentityStore, TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, TokenCreateResult } from '@spinajs/authn/contracts';
import { FakeIdentityStore } from '@spinajs/authn-testing';
import type { TestApp } from '@spinajs/testing';
import { TimeSpan, withTimeout } from '@spinajs/util';

import { createTokenApp, insertUserRow } from './app.js';

const DAY_MS = 86_400_000;
const OWNER: IdentityRef = { type: 'user', id: '6f1d3a52-6f0e-4c1b-9a43-3f6b2c9e0d11' };

// What a users seed does through PasswordService: the TokenService is resolved and used in a migration seed. The
// database is a file, so migrate-up and the application boot after it are separate apps on one database.
describe('the TokenService in a migration seed', function () {
  this.timeout(30000);

  const ctx = (): AuthnContext => ({ now: new Date(), purpose: 'request' });
  let created: TokenCreateResult | undefined;
  let seeds = 0;
  let dir = '';
  let app: TestApp | undefined;

  class SeedTokenAtBoot_2099_01_01_00_00_00 extends OrmMigration {
    public async up(connection: OrmDriver): Promise<void> {
      await insertUserRow(OWNER.id, connection);
    }
    public async down(): Promise<void> {}
    public async data(): Promise<void> {
      seeds++;
      const tokens = await DI.resolve(TokenService);
      created = await tokens.create(OWNER, { name: 'boot-seed', kind: 'pat', expiresAt: new Date(Date.now() + DAY_MS) }, ctx());
    }
  }

  const boot = async () => {
    const opened = await createTokenApp({
      filename: path.join(dir, 'token-seed.sqlite'),
      register: (container) => {
        container.register(FakeIdentityStore).as(IdentityStore);
        // Here, not at load time: the other suites boot the same migration registry.
        Migration('default')(SeedTokenAtBoot_2099_01_01_00_00_00);
      },
    });
    app = opened.app;
    return opened;
  };

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spinajs-token-seed-'));
    const { db } = await boot();
    await withTimeout(db.migrate(app!.container), TimeSpan.fromSeconds(10));
  });

  after(async () => {
    await app?.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('migrate-up runs the seed, which creates a token for a user row through the TokenService', () => {
    expect(seeds).to.equal(1);
    expect(created?.ok, 'the seed created its token').to.equal(true);
  });

  it('an application boot afterwards runs no seed, and the seeded token validates', async () => {
    await app?.dispose();
    await boot();

    await DI.resolve(Orm);

    expect(seeds, 'the application boot ran a seed').to.equal(1);
    (DI.resolve(IdentityStore) as FakeIdentityStore).add({ id: OWNER.id, login: 'boot-seed' });
    const tokens = await DI.resolve(TokenService);
    const validation = await tokens.validate((created as Extract<TokenCreateResult, { ok: true }>).plaintext, ctx());
    expect(validation.ok).to.equal(true);
  });
});
