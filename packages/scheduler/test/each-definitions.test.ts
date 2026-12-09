import { expect } from 'chai';
import {
  buildDefinitions,
  definitionHash,
  NoScheduleTenancy,
  resolveSchedulerConfig,
  SCHEDULER_CONFIGURATION_SCHEMA,
  ScheduledTask,
  ScheduleValidationError,
  serializeDefinition,
} from '../src/index.js';
import type { ScheduleOptions } from '../src/index.js';
import { makeDef } from './support/fixtures.js';

class Task extends ScheduledTask {}

const build = (options: ScheduleOptions) => () =>
  buildDefinitions({
    declarations: [{ name: 'x', options, target: Task }],
    config: [],
    tickMs: 1000,
    validateParamsSchema: () => null,
  });

describe("tenancy: 'each' in a definition", () => {
  it('defaults to one global instance', () => {
    expect(makeDef('x', { every: '1m' }, Task).tenancy).to.eq('none');
  });

  it("takes 'each', and refuses it with runOn: all and refuses an unknown value", () => {
    expect(makeDef('x', { every: '1m', tenancy: 'each' }, Task).tenancy).to.eq('each');
    expect(build({ every: '1m', tenancy: 'each', runOn: 'all' })).to.throw(
      ScheduleValidationError,
      /tenancy 'each' cannot be combined with runOn: all/,
    );
    expect(build(JSON.parse('{"every":"1m","tenancy":"every"}') as ScheduleOptions)).to.throw(
      ScheduleValidationError,
      /tenancy must be none or each/,
    );
  });

  it('keeps the stored definition and the hash of a global schedule as they were', () => {
    const before = makeDef('x', { every: '1m' }, Task);
    expect(serializeDefinition(before)).to.not.have.property('tenancy');
    expect(definitionHash(makeDef('x', { every: '1m', tenancy: 'none' }, Task))).to.eq(definitionHash(before));
    expect(serializeDefinition(makeDef('x', { every: '1m', tenancy: 'each' }, Task))).to.include({ tenancy: 'each' });
  });

  it('reads the tenancy keys with their defaults and validates them', () => {
    expect(resolveSchedulerConfig(undefined).tenancy).to.deep.eq({ reconcileInterval: 60_000, concurrency: 10 });
    expect(
      resolveSchedulerConfig(JSON.parse('{"tenancy":{"concurrency":2}}') as Parameters<typeof resolveSchedulerConfig>[0])
        .tenancy,
    ).to.deep.eq({ reconcileInterval: 60_000, concurrency: 2 });
    expect(SCHEDULER_CONFIGURATION_SCHEMA.properties.schedules.items.properties.tenancy).to.deep.eq({
      enum: ['none', 'each'],
    });
    expect(SCHEDULER_CONFIGURATION_SCHEMA.properties.tenancy.properties).to.deep.eq({
      reconcileInterval: { type: 'integer', minimum: 1000 },
      concurrency: { type: 'integer', minimum: 1 },
    });
  });

  it('knows no tenant by default, and shows every caller the rows of no tenant', async () => {
    const none = new NoScheduleTenancy();
    expect(await none.activeTenants()).to.deep.eq([]);
    // { kind: 'all' } here would let a process that lacks the tenancy import show every tenant's rows
    expect(none.visibility()).to.deep.eq({ kind: 'none' });
  });
});
