import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { ICompilerOutput, OrmDriver, PlanNode } from '@spinajs/orm';

import { RunModel, ScheduleModel, Scheduler_2026_12_16_00_00_00 } from '../src/index.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';

const driver = (): OrmDriver => {
  const found = DI.get(Orm)?.Connections.get('default');
  if (!found) throw new Error('the default connection is missing');
  return found;
};

const columnsOf = async (table: string, name: string): Promise<string[] | undefined> =>
  (await driver().schema().tableIndexes(table)).find((i) => i.name === name)?.columns;

const flatten = (node: PlanNode): PlanNode[] => [node, ...node.children.flatMap(flatten)];

/** The steps of SQLite's plan for `query`, as `SEARCH __scheduler_run USING INDEX …` lines. */
async function planOf(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): Promise<string[]> {
  const compiled = query.toDB();
  const statement = Array.isArray(compiled) ? compiled[0] : compiled;
  const plan = await driver().explain?.(statement.expression ?? '', statement.bindings ?? [], false);
  if (!plan) throw new Error('the default connection cannot explain a query');
  return flatten(plan.root).map((n) => `${n.label} ${n.detail ?? ''}`.trim());
}

describe('Scheduler_2026_12_16_00_00_00: indexes led by the tenant', function () {
  this.timeout(30_000);

  beforeEach(() => bootTestEnv());

  after(() => disposeTestEnv());

  it('leads an index of __scheduler and of __scheduler_run with Tenant', async () => {
    expect(await columnsOf('__scheduler', '__scheduler_tenant')).to.deep.eq(['Tenant', 'Name']);
    expect(await columnsOf('__scheduler_run', '__scheduler_run_tenant')).to.deep.eq(['Tenant', 'Id']);
  });

  it("finds one tenant's instances and its next page of runs by those indexes", async () => {
    const instances = await planOf(ScheduleModel.query().where('Tenant', 'acme'));
    expect(instances.some((step) => /INDEX __scheduler_tenant \(Tenant=\?\)/.test(step))).to.eq(true);

    // the page query of deleteScheduleTenantRows: the index also gives the order, no sort of the tenant's runs
    const page = await planOf(RunModel.query().select('Id').where('Tenant', 'acme').orderBy('Id').take(500));
    expect(page.some((step) => /INDEX __scheduler_run_tenant \(Tenant=\?\)/.test(step))).to.eq(true);
    expect(page.some((step) => step.includes('TEMP B-TREE'))).to.eq(false);
  });

  it('creates and drops unconditionally on a driver that cannot list indexes', async () => {
    const blind = new Proxy(driver(), {
      get: (target, property): unknown => {
        const value: unknown = Reflect.get(target, property, target);
        return property === 'supportedFeatures' ? () => ({ ...target.supportedFeatures(), tableIndexes: false }) : value;
      },
    });
    const migration = new Scheduler_2026_12_16_00_00_00();
    await migration.down(blind);
    expect(await columnsOf('__scheduler_run', '__scheduler_run_tenant')).to.eq(undefined);
    await migration.up(blind);
    expect(await columnsOf('__scheduler_run', '__scheduler_run_tenant')).to.deep.eq(['Tenant', 'Id']);
  });

  it('changes nothing when it runs a second time in either direction', async () => {
    const migration = new Scheduler_2026_12_16_00_00_00();
    await migration.up(driver());
    expect(await columnsOf('__scheduler_run', '__scheduler_run_tenant')).to.deep.eq(['Tenant', 'Id']);

    await migration.down(driver());
    await migration.down(driver());
    expect(await columnsOf('__scheduler', '__scheduler_tenant')).to.eq(undefined);
    expect(await columnsOf('__scheduler_run', '__scheduler_run_tenant')).to.eq(undefined);

    await migration.up(driver());
    expect(await columnsOf('__scheduler', '__scheduler_tenant')).to.deep.eq(['Tenant', 'Name']);
  });
});
