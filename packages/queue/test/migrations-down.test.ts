import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { MigrationTransactionMode, Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import {
  Queue_2022_10_18_01_13_00,
  Queue_2026_06_30_00_00_00,
  Queue_2026_07_02_00_00_00,
  Queue_2026_07_10_00_00_00,
  Queue_2026_07_17_00_00_00,
  Queue_2026_10_03_00_00_00,
  Queue_2026_10_17_00_00_00,
} from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

class MigrationsDownConf extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      db: {
        DefaultConnection: 'queue',
        Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'queue', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } }],
      },
    };
  }
}

const driver = (): OrmDriver => DI.get(Orm)!.Connections.get('queue')!;
const columns = async (): Promise<string[]> => (await driver().schema().tableInfo('queue_jobs')).map((c) => c.Name);

describe('queue migrations down()', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.clearCache();
    DI.register(MigrationsDownConf).as(Configuration);
    await DI.resolve(Configuration);
    await migrateTestDatabase();
  });

  it('rolls back the migrations after 07_02 and applies them again', async () => {
    const later = [new Queue_2026_07_10_00_00_00(), new Queue_2026_07_17_00_00_00(), new Queue_2026_10_03_00_00_00(), new Queue_2026_10_17_00_00_00()];
    for (const migration of [...later].reverse()) {
      await migration.down(driver());
    }
    expect(await columns()).to.not.include.any.members(['Phase', 'Message', 'InitiatorType', 'InitiatorId']);

    for (const migration of later) {
      await migration.up(driver());
    }
    expect(await columns()).to.include.members(['Phase', 'Message', 'InitiatorType', 'InitiatorId']);
  });

  it('refuses to narrow the columns of 07_02', async () => {
    await expect(new Queue_2026_07_02_00_00_00().down(driver())).to.be.rejectedWith(/cannot be undone/);
  });

  it('drops the Attempt column and then the table', async () => {
    await new Queue_2026_06_30_00_00_00().down(driver());
    expect(await columns()).to.not.include('Attempt');

    await new Queue_2022_10_18_01_13_00().down(driver());
    expect(await driver().schema().tableExists('queue_jobs')).to.be.false;
  });
});
