import { DI } from '@spinajs/di';
import { DataValidator } from '@spinajs/validation';
import shipped from '../../src/config/scheduler.js';
import { SCHEDULER_CONFIGURATION_SCHEMA } from '../../src/index.js';
import type { SchedulerConfig } from '../../src/index.js';

/** The shipped `scheduler` section: what an app that configures nothing reads. */
export function shippedSchedulerConfig(): SchedulerConfig {
  return { ...structuredClone(shipped.scheduler), schedules: [] };
}

/** Validates `value` against the scheduler schema, filling its defaults in place. Needs a booted test env. */
export async function applySchedulerSchema(value: Record<string, unknown>): Promise<{ ok: boolean; value: Record<string, unknown> }> {
  const validator = await DI.resolve(DataValidator);
  // $id and the custom keyword are only meaningful to @spinajs/configuration's own ajv instance
  const { $id: _id, $configurationModule: _module, ...schema } = SCHEDULER_CONFIGURATION_SCHEMA;
  const [ok] = validator.tryValidate(schema, value);
  return { ok, value };
}
