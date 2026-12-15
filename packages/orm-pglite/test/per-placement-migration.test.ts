import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { MIGRATION_TABLE_NAME, Migration, MigrationRunner, Orm, OrmMigration, QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const INSTANCE = 'orm-pglite-per-placement-test';

@Migration('ppc')
export class PpcShared_2026_11_25_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('ppc_users', (t) => {
      t.int('Id').primaryKey();
    });
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

@Migration('ppc', { PerPlacement: true })
export class PpcPlaced_2026_11_25_00_00_01 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('ppc_invoices', (t) => {
      t.int('Id').primaryKey();
    });
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

const configuration: Class<Configuration> = class PerPlacementConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', SILENT);
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: 'ppc', Migration: { Check: 'off' }, Options: { Shared: INSTANCE, Schema: 'ppc_shared' } }] });
  }
};

describe('per-placement migrations on PGlite', function () {
  let app: TestApp;
  let orm: Orm;
  let base: PgliteOrmDriver;
  let runner: MigrationRunner;

  const names = (executed: OrmMigration[]): string[] => executed.map((m) => m.constructor.name);
  const schemasOf = (table: string): Promise<unknown> => base.executeOnDb('SELECT table_schema AS s FROM information_schema.tables WHERE table_name = ? ORDER BY 1', [table], QueryContext.Select);

  before(async () => {
    app = await createTestApp({ configuration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    orm = await app.resolve<Orm>(Orm);
    const driver = orm.Connections.get('ppc');
    if (!(driver instanceof PgliteOrmDriver)) throw new Error('no connection ppc');
    base = driver;
    runner = new MigrationRunner(orm);
  });

  after(async () => {
    await app.dispose();
  });

  it('applies the unmarked migration on the connection and skips the marked one', async () => {
    expect(names((await runner.up(undefined, { connection: 'ppc' })).executed)).to.deep.equal(['PpcShared_2026_11_25_00_00_00']);
    expect(await schemasOf('ppc_users')).to.deep.equal([{ s: 'ppc_shared' }]);
    expect(await schemasOf('ppc_invoices')).to.deep.equal([]);
    expect((await runner.status({ connection: 'ppc' })).map((e) => e.name)).to.deep.equal(['PpcShared_2026_11_25_00_00_00']);
  });

  it('applies the marked migration in a tenant schema, with a tracking table of its own, once', async () => {
    await base.executeOnDb('CREATE SCHEMA IF NOT EXISTS "ppc_t1"', [], QueryContext.Schema);
    orm.addConnection('ppc#t1', { ...base.Options, Options: { Shared: INSTANCE, Schema: ['ppc_t1'] } });

    expect(names((await runner.up(undefined, { connection: 'ppc', placement: 'ppc#t1' })).executed)).to.deep.equal(['PpcPlaced_2026_11_25_00_00_01']);
    expect(await schemasOf('ppc_invoices')).to.deep.equal([{ s: 'ppc_t1' }]);
    expect(await schemasOf(MIGRATION_TABLE_NAME)).to.deep.equal([{ s: 'ppc_shared' }, { s: 'ppc_t1' }]);
    expect((await runner.pending(undefined, 'ppc', 'ppc#t1')).map((e) => e.name)).to.deep.equal([]);
    expect(names((await runner.up(undefined, { connection: 'ppc', placement: 'ppc#t1' })).executed)).to.deep.equal([]);

    expect((await runner.status({ connection: 'ppc', placement: 'ppc#t1' })).map((e) => e.name)).to.deep.equal(['PpcPlaced_2026_11_25_00_00_01']);
    expect(names(await runner.down(undefined, { connection: 'ppc', placement: 'ppc#t1' }))).to.deep.equal(['PpcPlaced_2026_11_25_00_00_01']);
    expect((await runner.status({ connection: 'ppc' })).map((e) => [e.name, e.applied])).to.deep.equal([['PpcShared_2026_11_25_00_00_00', true]]);

    await orm.removeConnection('ppc#t1');
  });

  it('fails one placement run without touching another, leaves it failed and unlocked, and resolves it on the placement', async () => {
    for (const schema of ['ppc_t2', 'ppc_t3']) await base.executeOnDb(`CREATE SCHEMA IF NOT EXISTS "${schema}"`, [], QueryContext.Schema);
    // a table of that name already in ppc_t3: the marked migration's CREATE TABLE fails there
    await base.executeOnDb('CREATE TABLE "ppc_t3".ppc_invoices ("Id" int)', [], QueryContext.Schema);
    orm.addConnection('ppc#t2', { ...base.Options, Options: { Shared: INSTANCE, Schema: ['ppc_t2'] } });
    orm.addConnection('ppc#t3', { ...base.Options, Options: { Shared: INSTANCE, Schema: ['ppc_t3'] } });

    try {
      await expect(runner.up(undefined, { connection: 'ppc', placement: 'ppc#t3' })).to.be.rejected;
      expect(names((await runner.up(undefined, { connection: 'ppc', placement: 'ppc#t2' })).executed)).to.deep.equal(['PpcPlaced_2026_11_25_00_00_01']);
      expect((await runner.pending(undefined, 'ppc', 'ppc#t3')).map((e) => [e.name, e.connection, e.failed])).to.deep.equal([['PpcPlaced_2026_11_25_00_00_01', 'ppc#t3', true]]);
      expect((await runner.status({ connection: 'ppc' })).map((e) => e.name)).to.deep.equal(['PpcShared_2026_11_25_00_00_00']);

      // the failed run released the lock of ppc#t3: the next run takes it and stops at the failed row instead of waiting
      await expect(runner.up(undefined, { connection: 'ppc', placement: 'ppc#t3' })).to.be.rejectedWith('failed previously');

      await base.executeOnDb('DROP TABLE "ppc_t3".ppc_invoices', [], QueryContext.Schema);
      await runner.resolve('PpcPlaced_2026_11_25_00_00_01', 'rolled-back', { connection: 'ppc', placement: 'ppc#t3' });
      expect(names((await runner.up(undefined, { connection: 'ppc', placement: 'ppc#t3' })).executed)).to.deep.equal(['PpcPlaced_2026_11_25_00_00_01']);
    } finally {
      await orm.removeConnection('ppc#t2');
      await orm.removeConnection('ppc#t3');
    }
  });
});
