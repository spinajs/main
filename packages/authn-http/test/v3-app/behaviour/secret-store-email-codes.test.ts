import 'mocha';
import { expect } from 'chai';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { SecretStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import type { EmailCodes } from '@spinajs/authn-local';
import type { DbSecretStore } from '@spinajs/authn-orm';
import { FakeClock } from '@spinajs/authn-testing';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

import { dropOwnCompiledDirs } from '../../token-db-common.js';

const ALICE: IdentityRef = { type: 'user', id: '0b6a3c1e-8a55-4c41-9f0e-4b1d2a7c9e10' };
const BOB: IdentityRef = { type: 'user', id: '5e0d7f3a-2b44-4d8e-a1c9-6f2e8b3d0c21' };
const TTL = 600;

/** A well-formed code that is not `code`. */
const otherThan = (code: string): string => (code === '000000' ? '111111' : '000000');

class CodesDbConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    dropOwnCompiledDirs(this);
  }

  protected onLoad(): unknown {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      db: { DefaultConnection: 'email-codes', Connections: [{ Name: 'email-codes', Driver: 'orm-driver-sqlite', Filename: ':memory:' }] },
    };
  }
}

// authn-orm's root registers DbAuthnThrottle over the app's throttle: its files are loaded one by one, as in n8b-harness.ts.
const ORM_LIB = new URL('../../../../authn-orm/lib/', import.meta.url);
const ormModule = async <T>(file: string): Promise<T> => (await import(new URL(file, ORM_LIB).href)) as T;

// Sorts after n8b.test.ts, which has loaded authn-local by then: importing it registers its PasswordService.
describe('emailed codes over the database secret store', function () {
  this.timeout(60000);

  let orm: Orm;
  let clock: FakeClock;
  let secrets: DbSecretStore;
  let codes: EmailCodes;

  before(async () => {
    const { EmailCodes: Codes } = await import('@spinajs/authn-local');
    await ormModule('migrations/AuthnInitial_2026_10_02_00_00_00.js');
    const { DbSecretStore: Store } = await ormModule<Pick<typeof import('@spinajs/authn-orm'), 'DbSecretStore'>>('secrets/db-secret-store.js');

    const container = DI.child();
    container.register(AUTHN_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    container.register(CodesDbConfiguration).as(Configuration);
    container.register(SqliteOrmDriver).as('orm-driver-sqlite');
    await container.resolve(Configuration);
    ({ orm } = await migrateTestDatabase(container));
    secrets = new Store();
    container.register(() => secrets).as(SecretStore);
    // Registered here too: a singleton that only the root knows is built with the root's store.
    container.register(Codes).asSelf();
    codes = await container.resolve(Codes);
  });

  after(async () => {
    await orm?.dispose();
  });

  beforeEach(async () => {
    await orm.Connections.get('default')!.del().from('authn_secret').where(true);
    clock = new FakeClock(new Date('2026-06-01T10:00:00.000Z'));
    clock.install();
  });

  afterEach(() => {
    clock.uninstall();
  });

  it('issues a code that is accepted once', async () => {
    const code = await codes.issue(ALICE, TTL);

    expect(code).to.match(/^\d{6}$/);
    expect(await codes.verify(ALICE, code)).to.eq(true);
    expect(await codes.verify(ALICE, code)).to.eq(false);
  });

  it('refuses a wrong code and still accepts the right one within five attempts', async () => {
    const code = await codes.issue(ALICE, TTL);

    for (let i = 0; i < 4; i++) expect(await codes.verify(ALICE, otherThan(code))).to.eq(false);
    expect(await codes.verify(ALICE, code)).to.eq(true);
  });

  it('voids the code after five wrong attempts, until a new one is issued', async () => {
    const code = await codes.issue(ALICE, TTL);
    for (let i = 0; i < 5; i++) expect(await codes.verify(ALICE, otherThan(code))).to.eq(false);

    expect(await codes.verify(ALICE, code)).to.eq(false);
    expect(await codes.verify(ALICE, await codes.issue(ALICE, TTL))).to.eq(true);
  });

  it('a code lives as long as its lifetime', async () => {
    const first = await codes.issue(ALICE, TTL);
    clock.advance(TTL * 1000 - 1);
    expect(await codes.verify(ALICE, first)).to.eq(true);

    const second = await codes.issue(ALICE, TTL);
    clock.advance(TTL * 1000);
    expect(await codes.verify(ALICE, second)).to.eq(false);
  });

  it('serves two users at once, each with their own attempts', async () => {
    const [alice, bob] = await Promise.all([codes.issue(ALICE, TTL), codes.issue(BOB, TTL)]);
    for (let i = 0; i < 5; i++) expect(await codes.verify(ALICE, otherThan(alice))).to.eq(false);

    expect(await codes.verify(BOB, bob)).to.eq(true);
    expect(await codes.verify(ALICE, alice)).to.eq(false);
  });

  it('lets two users hold the same code', async () => {
    await codes.issue(ALICE, TTL);
    await codes.issue(BOB, TTL);
    await secrets.issue(ALICE, 'email-code', TTL, '123456');
    await secrets.issue(BOB, 'email-code', TTL, '123456');

    expect(await codes.verify(ALICE, '123456')).to.eq(true);
    expect(await codes.verify(BOB, '123456')).to.eq(true);
  });
});
