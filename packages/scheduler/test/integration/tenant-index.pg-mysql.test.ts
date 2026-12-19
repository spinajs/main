import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { Scheduler_2026_12_16_00_00_00 } from '../../src/index.js';
import { bootRealDb, REAL_DB_TARGETS } from './real-db.js';

const driver = (): OrmDriver => {
  const found = DI.get(Orm)?.Connections.get('it');
  if (!found) throw new Error('the it connection is missing');
  return found;
};

const columnsOf = async (table: string, name: string): Promise<string[] | undefined> =>
  ((await driver().tableIndexes?.(table)) ?? []).find((i) => i.name === name)?.columns;

for (const target of REAL_DB_TARGETS) {
  (target.enabled ? describe : describe.skip)(`indexes led by the tenant (${target.name})`, function () {
    this.timeout(60_000);

    beforeEach(() => bootRealDb(target));

    it('creates them with the tables and changes nothing when it runs a second time in either direction', async () => {
      expect(await columnsOf('__scheduler', '__scheduler_tenant')).to.deep.eq(['Tenant', 'Name']);
      expect(await columnsOf('__scheduler_run', '__scheduler_run_tenant')).to.deep.eq(['Tenant', 'Id']);

      const migration = new Scheduler_2026_12_16_00_00_00();
      await migration.up(driver());
      await migration.down(driver());
      await migration.down(driver());
      expect(await columnsOf('__scheduler', '__scheduler_tenant')).to.eq(undefined);
      expect(await columnsOf('__scheduler_run', '__scheduler_run_tenant')).to.eq(undefined);

      await migration.up(driver());
      expect(await columnsOf('__scheduler', '__scheduler_tenant')).to.deep.eq(['Tenant', 'Name']);
      expect(await columnsOf('__scheduler_run', '__scheduler_run_tenant')).to.deep.eq(['Tenant', 'Id']);
    });
  });
}
