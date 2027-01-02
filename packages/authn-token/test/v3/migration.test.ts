import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ConnectionState, OrmDriver, OrmMigrator } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';

import { AccessToken } from '../../src/models/AccessToken.js';
import { AuthnTokenRotation_2026_10_21_00_00_00 } from '../../src/migrations/AuthnTokenRotation_2026_10_21_00_00_00.js';
import { AuthnTokenTenant_2026_12_15_00_00_00 } from '../../src/migrations/AuthnTokenTenant_2026_12_15_00_00_00.js';
import { RbacHttpTokenInitial_2026_08_11_01_00_00 } from '../../src/migrations/RbacHttpTokenInitial_2026_08_11_01_00_00.js';
import { bootV3Db, insertUserRow, shutdownV3Db } from './db.js';

const COLUMNS = ['Id', 'Uuid', 'Name', 'Token', 'Roles', 'Profile', 'ExpiresAt', 'CreatedAt', 'LastUsedAt', 'user_id', 'Scope', 'Kind', 'RevokedAt', 'LastUsedIp', 'PreviousToken', 'PreviousValidUntil', 'Tenant'];

const tokenRow = (owner: number, over: Record<string, unknown> = {}) => ({ Uuid: uuidv4(), Name: 'row', Token: uuidv4().replace(/-/g, '').repeat(2), Roles: 'user', ExpiresAt: DateTime.now().plus({ days: 1 }), user_id: owner, ...over });

describe('RbacHttpTokenInitial migration', function () {
  this.timeout(15000);

  let connection: OrmDriver;
  let owner: number;
  const migration = new RbacHttpTokenInitial_2026_08_11_01_00_00();

  before(async () => {
    connection = await bootV3Db();
    owner = await insertUserRow(uuidv4());
  });

  after(async () => {
    await shutdownV3Db();
  });

  async function columns(): Promise<string[]> {
    return (await connection.schema().tableInfo('rbac_access_tokens')).map((c) => c.Name);
  }

  it('creates rbac_access_tokens with the 3.0 columns', async () => {
    expect(await columns()).to.have.members(COLUMNS);
  });

  it('adds the nullable PreviousToken and PreviousValidUntil, which a row inserted without them leaves empty', async () => {
    const uuid = uuidv4();
    await connection
      .insert()
      .into('rbac_access_tokens')
      .values({ Uuid: uuid, Name: 'no rotation', Token: 'p'.repeat(64), Roles: 'user', ExpiresAt: DateTime.now().plus({ days: 1 }), user_id: owner });

    const loaded = await AccessToken.where('Uuid', uuid).firstOrFail();
    expect(loaded.PreviousToken ?? null).to.equal(null);
    expect(loaded.PreviousValidUntil ?? null).to.equal(null);
  });

  // SQL Server counts two empty values as equal in a unique index, so a second token could not be stored there.
  it('has no unique index on PreviousToken', async () => {
    const previous = 'q'.repeat(64);
    await connection.insert().into('rbac_access_tokens').values(tokenRow(owner, { PreviousToken: previous }));
    await connection.insert().into('rbac_access_tokens').values(tokenRow(owner, { PreviousToken: previous }));

    expect(await AccessToken.where('PreviousToken', previous)).to.have.length(2);
  });

  it('defaults Kind to pat for a row inserted without it', async () => {
    const uuid = uuidv4();
    await connection
      .insert()
      .into('rbac_access_tokens')
      .values({ Uuid: uuid, Name: 'no kind', Token: 'k'.repeat(64), Roles: 'user', ExpiresAt: DateTime.now().plus({ days: 1 }), user_id: owner });

    const rows = (await connection.select().from('rbac_access_tokens').where({ Uuid: uuid })) as Array<{ Kind: string }>;
    expect(rows[0].Kind).to.equal('pat');

    const loaded = await AccessToken.where('Uuid', uuid).firstOrFail();
    expect(loaded.Kind).to.equal('pat');
    expect(loaded.Scope).to.be.null;
    expect(loaded.RevokedAt).to.be.null;
  });

  it('stores Kind pat for a row built through the model without a valid kind', async () => {
    expect(new AccessToken().Kind).to.equal('pat');
    expect(new AccessToken({ Kind: 'bogus' as never }).Kind).to.equal('pat');
    expect(new AccessToken({ Kind: 'agent' }).Kind).to.equal('agent');
    expect(new AccessToken({ Kind: 'service' }).Kind).to.equal('service');

    const token = new AccessToken({ Name: 'model', Token: 'm'.repeat(64), Roles: ['user'], ExpiresAt: DateTime.now().plus({ days: 1 }), user_id: owner });
    await token.insert();

    const rows = (await connection.select().from('rbac_access_tokens').where({ Uuid: token.Uuid })) as Array<{ Kind: string }>;
    expect(rows[0].Kind).to.equal('pat');
  });

  it('the test users table refuses a duplicate Uuid or Login, as RBACInitial does', async () => {
    const uuid = uuidv4();
    await insertUserRow(uuid);
    const values = (over: Record<string, unknown>) => ({ Uuid: uuidv4(), Email: `${uuidv4()}@spinajs.test`, Password: 'x', Login: uuidv4(), IsActive: 1, ...over });

    const sameUuid = await connection
      .insert()
      .into('users')
      .values(values({ Uuid: uuid }))
      .catch((e: unknown) => e);
    expect(sameUuid, 'duplicate Uuid').to.be.instanceOf(Error);
    const sameLogin = await connection
      .insert()
      .into('users')
      .values(values({ Login: uuid }))
      .catch((e: unknown) => e);
    expect(sameLogin, 'duplicate Login').to.be.instanceOf(Error);
  });

  it('down of the later migrations removes their columns, and up adds them again', async () => {
    const rotation = new AuthnTokenRotation_2026_10_21_00_00_00();
    const tenant = new AuthnTokenTenant_2026_12_15_00_00_00();

    await tenant.down(connection);
    await rotation.down(connection);
    expect(await columns()).to.not.include.any.members(['PreviousToken', 'PreviousValidUntil', 'Tenant']);

    await rotation.up(connection);
    await tenant.up(connection);
    expect(await columns()).to.have.members(COLUMNS);
  });

  it('refuses to drop the Tenant column while a token is bound to a tenant', async () => {
    const uuid = uuidv4();
    await connection
      .insert()
      .into('rbac_access_tokens')
      .values({ Uuid: uuid, Name: 'tenant', Token: 't'.repeat(64), Roles: 'user', user_id: owner, Tenant: 'acme' });

    const error = await new AuthnTokenTenant_2026_12_15_00_00_00().down(connection).catch((e: unknown) => e);

    expect(error).to.be.instanceOf(Error);
    expect(await columns()).to.include('Tenant');
    await connection.del().from('rbac_access_tokens').where('Uuid', uuid);
  });

  it('down drops the table', async () => {
    await migration.down(connection);
    try {
      expect(await connection.schema().tableExists('rbac_access_tokens')).to.equal(false);
    } finally {
      await migration.up(connection);
      await new AuthnTokenRotation_2026_10_21_00_00_00().up(connection);
      await new AuthnTokenTenant_2026_12_15_00_00_00().up(connection);
    }

    expect(await columns()).to.have.members(COLUMNS);
  });
});

describe('upgrade from 3.x', function () {
  this.timeout(30000);

  after(async () => {
    await shutdownV3Db();
  });

  it('history row of 3.x plus migrate: runs only the migrations 3.x does not have', async () => {
    const connection = await bootV3Db();
    // Back to the state 3.x leaves: a unique index on PreviousToken, no tenant column, and the first migration recorded
    // under its released name.
    await connection.index().table('rbac_access_tokens').name('access_token_previous_hash_idx').drop();
    await connection.index().unique().table('rbac_access_tokens').name('access_token_previous_hash_idx').columns(['PreviousToken']);
    await new AuthnTokenTenant_2026_12_15_00_00_00().down(connection);
    await connection.del().from('orm_migrations').whereIn('Migration', ['AuthnTokenTenant_2026_12_15_00_00_00', 'AuthnTokenPreviousIndex_2026_12_31_00_00_00']);
    await connection.update().in('orm_migrations').update({ Migration: 'RbacHttpTokenInitial_2026_08_11_01_00_00' }).where('Migration', 'like', '%Initial_2026_08_11_01_00_00');

    const applied = await (await DI.resolve(OrmMigrator)).migrate();

    expect(applied.map((m) => m.constructor.name)).to.deep.equal(['AuthnTokenTenant_2026_12_15_00_00_00', 'AuthnTokenPreviousIndex_2026_12_31_00_00_00']);
    expect((await connection.schema().tableInfo('rbac_access_tokens')).map((c) => c.Name)).to.have.members(COLUMNS);

    const owner = await insertUserRow(uuidv4());
    const previous = 'r'.repeat(64);
    await connection.insert().into('rbac_access_tokens').values(tokenRow(owner, { PreviousToken: previous }));
    await connection.insert().into('rbac_access_tokens').values(tokenRow(owner, { PreviousToken: previous }));
  });
});

describe('v3 test database', () => {
  it('shutdownV3Db closes the connection', async function () {
    this.timeout(15000);
    const connection = await bootV3Db();
    expect(connection.Lifecycle.State).to.equal(ConnectionState.Connected);

    await shutdownV3Db();
    expect(connection.Lifecycle.State).to.equal(ConnectionState.Disconnected);
  });

  // Asserted on the scan dir: a migration class an earlier suite imported stays registered and would mask a bad one.
  it("scans this package's migrations when the process runs from another directory", async function () {
    this.timeout(15000);
    const cwd = process.cwd();
    process.chdir(fileURLToPath(new URL('..', import.meta.url)));
    try {
      await bootV3Db();
      const scanned = DI.get(Configuration)!.get<string[]>(['system', 'dirs', 'migrations']);

      expect(scanned).to.include(fileURLToPath(new URL('../../src/migrations', import.meta.url)));
    } finally {
      process.chdir(cwd);
      await shutdownV3Db();
    }
  });
});
