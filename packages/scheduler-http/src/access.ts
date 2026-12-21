import { GLOBAL } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { typedExtractor } from '@spinajs/authz-http';
import { DI } from '@spinajs/di';
import { ScheduleTenancy } from '@spinajs/scheduler';

/** For routes over rows no tenant owns: retention, error groups and schedule streams mix the runs of every tenant. */
export const PLATFORM = { resource: typedExtractor(GLOBAL.type, () => GLOBAL) };

/** The tenant whose rows the scheduler service shows this request, else `$global`. */
export const REQUEST_SCOPE = {
  resource: (): ResourceRef => {
    const seen = DI.resolve(ScheduleTenancy).visibility();
    return seen.kind === 'tenant' ? { type: 'tenant', id: seen.id } : GLOBAL;
  },
};
