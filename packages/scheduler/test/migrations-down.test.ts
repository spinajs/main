import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { Scheduler_2026_10_15_00_00_00, Scheduler_2026_11_16_00_00_00, Scheduler_2026_11_26_00_00_00, Scheduler_2026_12_16_00_00_00 } from '../src/index.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';

const TABLES = ['__scheduler', '__scheduler_run', '__scheduler_run_attempt', '__scheduler_run_step', '__scheduler_run_log', '__scheduler_journal_pos', '__scheduler_error'];

const driver = (): OrmDriver => DI.get(Orm)!.Connections.get('sqlite')!;
const existing = async (): Promise<string[]> => {
  const found: string[] = [];
  for (const table of TABLES) {
    if (await driver().schema().tableExists(table)) found.push(table);
  }
  return found;
};

describe('scheduler migrations down()', () => {
  afterEach(disposeTestEnv);

  it('rolls every migration back and applies them again', async () => {
    await bootTestEnv();
    const migrations = [new Scheduler_2026_10_15_00_00_00(), new Scheduler_2026_11_16_00_00_00(), new Scheduler_2026_11_26_00_00_00(), new Scheduler_2026_12_16_00_00_00()];

    for (const migration of [...migrations].reverse()) {
      await migration.down(driver());
    }
    expect(await existing()).to.deep.equal([]);

    for (const migration of migrations) {
      await migration.up(driver());
    }
    expect(await existing()).to.deep.equal(TABLES);
  });
});
