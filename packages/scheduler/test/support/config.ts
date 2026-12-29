import { DI } from '@spinajs/di';
import { DataValidator } from '@spinajs/validation';
import { SCHEDULER_CONFIGURATION_SCHEMA } from '../../src/index.js';
import type { SchedulerConfig } from '../../src/index.js';

const DEFAULTS = {
  enabled: true,
  tick: 1000,
  leaseTtl: 60000,
  shutdownGrace: 30000,
  progressFlush: 1000,
  runLogLimit: 1000,
  maxStepResultBytes: 65536,
  emitTimeout: '24h',
  retention: { enabled: true, schedule: '30 3 * * *', runs: '30d', logs: '7d', errors: '90d' },
  events: { pollInterval: 1000 },
  cli: {},
  tenancy: { reconcileInterval: 60000, concurrency: 10 },
};

/** The `scheduler` section of an app that configures nothing. */
export function shippedSchedulerConfig(): SchedulerConfig {
  return { ...structuredClone(DEFAULTS), schedules: [] };
}

/** Validates `value` against the scheduler schema, filling its defaults in place. Needs a booted test env. */
export async function applySchedulerSchema(value: Record<string, unknown>): Promise<{ ok: boolean; value: Record<string, unknown> }> {
  const validator = await DI.resolve(DataValidator);
  // $id and the custom keyword are only meaningful to @spinajs/configuration's own ajv instance
  const { $id: _id, $configurationModule: _module, ...schema } = SCHEDULER_CONFIGURATION_SCHEMA;
  const [ok] = validator.tryValidate(schema, value);
  return { ok, value };
}
