import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cli } from '@spinajs/cli';
import { Autoinject, DI } from '@spinajs/di';
import { Connection, Migration, Model, ModelBase, Orm, OrmMigration, PendingMigrationsException, Primary } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import type { OrmDriver } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { AuthnThrottle, IdentityStore, PasswordCredentialStore, SecretStore, SessionIssuer } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer } from '@spinajs/authn-testing';
import { useTestApp } from '@spinajs/testing';

import { PasswordMailer } from '../src/mailer.js';
import { PasswordAgeSource } from '../src/expiration.js';
import '../src/service.js';
import { ExpirePasswords } from '../src/cli/ExpirePasswords.js';
import { SetUserPassword } from '../src/cli/SetUserPassword.js';
import { RecordingBackoffThrottle, RecordingMailer } from './support/fakes.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const CONNECTION = 'authn-local-cli';
const TABLE = 'authn_local_cli_identities';

@Connection(CONNECTION)
@Model(TABLE)
class CliIdentityRow extends ModelBase {
  @Primary()
  public Id: number;

  public Login: string;
}

class CliIdentities_2026_10_21_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable(TABLE, (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Login', 64).notNull();
    });
    await connection.insert().into(TABLE).values({ Login: 'ann@example.com' });
  }

  public async down(): Promise<void> {}
}

/** A DB-backed store as an app's is: it injects the Orm, never the migrator, and queries a model. */
class DbBackedIdentityStore extends FakeIdentityStore {
  @Autoinject(Orm)
  protected Orm: Orm;

  public async findByLogin(login: string): Promise<IdentityRef | null> {
    const row = await CliIdentityRow.where('Login', login).first();
    return row ? super.findByLogin(login) : null;
  }
}

class DbBackedAgeSource extends PasswordAgeSource {
  @Autoinject(Orm)
  protected Orm: Orm;

  public rows = -1;

  public async passwordsSetBefore(): Promise<readonly IdentityRef[]> {
    this.rows = (await CliIdentityRow.all()).length;
    return [];
  }
}

/** Keeps the generated password off the test output; DI builds it as the cli builds the command. */
class QuietSetUserPassword extends SetUserPassword {
  protected print(): void {}
}

// The cli resolves only the command it runs, and the command boots the Orm its DB-backed stores query: that boot
// refuses a database migrate-up has not run on.
describe('authn-local cli commands boot the Orm', function () {
  this.timeout(60_000);

  let dir = '';
  beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spinajs-local-cli-'))));

  // In root: the models look for their connection there.
  const app = useTestApp(() => ({
    bootstrap: false,
    config: {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      authn: { local: { expiration: { enabled: true } } },
      system: { dirs: { cli: [fileURLToPath(new URL('../src/cli', import.meta.url))] } },
      db: {
        DefaultConnection: CONNECTION,
        // A file, so the migrate-up run and the command's boot are separate Orms on one database.
        Connections: [{ Driver: 'orm-driver-sqlite', Filename: path.join(dir, 'local-cli.sqlite'), Name: CONNECTION, Migration: { Table: 'orm_migrations' } }],
      },
    },
    register: (c) => {
      c.register(DbBackedIdentityStore).as(IdentityStore);
      c.register(MemoryPasswordCredentialStore).as(PasswordCredentialStore);
      c.register(MemorySessionIssuer).as(SessionIssuer);
      c.register(RecordingBackoffThrottle).as(AuthnThrottle);
      c.register(MemorySecretStore).as(SecretStore);
      c.register(RecordingMailer).as(PasswordMailer);
      c.register(DbBackedAgeSource).as(PasswordAgeSource);
      c.register(SqliteOrmDriver).as('orm-driver-sqlite');
      Migration(CONNECTION)(CliIdentities_2026_10_21_00_00_00);
    },
  }));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  async function migrateUp() {
    const { orm: tool } = await migrateTestDatabase(DI.child());
    await tool.dispose();
  }

  it('the commands refuse an unmigrated database when they run, and name migrate-up', async () => {
    await expect((await app().resolve(QuietSetUserPassword)).execute('ann@example.com', { generate: true })).to.be.rejectedWith(PendingMigrationsException, /npx spinajs migrate-up/);
    await expect((await app().resolve(ExpirePasswords)).execute()).to.be.rejectedWith(PendingMigrationsException, /npx spinajs migrate-up/);
  });

  for (const name of ['authn:password', 'authn:password-expire']) {
    it(`${name} --help works on an unmigrated database and boots no Orm`, async () => {
      app().container.register(() => ['node', 'spinajs', name, '--help']).as('__cli_argv_provider__');
      await app().resolve(Cli);
      expect(app().container.isResolved(Orm)).to.equal(false);
    });
  }

  it('authn:password finds the login through a DB-backed store and sets the password', async () => {
    await migrateUp();
    const ann = ((await app().resolve(IdentityStore)) as DbBackedIdentityStore).add({ login: 'ann@example.com' });

    await (await app().resolve(QuietSetUserPassword)).execute('ann@example.com', { generate: true });

    expect(await (await app().resolve(PasswordCredentialStore)).get(ann)).to.be.a('string');
  });

  it('authn:password-expire reads a DB-backed age source', async () => {
    await migrateUp();
    await (await app().resolve(ExpirePasswords)).execute();

    expect(((await app().resolve(PasswordAgeSource)) as DbBackedAgeSource).rows).to.equal(1);
  });
});
