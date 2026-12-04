import { DI } from '@spinajs/di';
import { ScheduleTenancy } from '../../src/index.js';
import type { ScheduleVisibility } from '../../src/index.js';

/** What the double answers; reset, it answers what NoScheduleTenancy answers. `fail`: the source throws. */
export const testTenancy: { tenants: string[]; visibility: ScheduleVisibility; fail: boolean } = {
  tenants: [],
  visibility: { kind: 'none' },
  fail: false,
};

export function resetTestTenancy(): void {
  testTenancy.tenants = [];
  testTenancy.visibility = { kind: 'none' };
  testTenancy.fail = false;
}

// DI keeps a registration for the rest of the process and the last one wins: every file that needs a tenant source
// shares this one double, so two doubles in two files cannot silence each other.
export class TestScheduleTenancy extends ScheduleTenancy {
  public activeTenants(): Promise<readonly string[]> {
    if (testTenancy.fail) return Promise.reject(new Error('registry down'));
    return Promise.resolve([...testTenancy.tenants]);
  }

  public visibility(): ScheduleVisibility {
    return testTenancy.visibility;
  }
}
DI.register(TestScheduleTenancy).as(ScheduleTenancy);

/** Runs `work` in a process without a tenant source: only the default `NoScheduleTenancy` is registered. */
export async function withoutTenantSource(work: () => Promise<void>): Promise<void> {
  DI.unregister(ScheduleTenancy, TestScheduleTenancy);
  try {
    await work();
  } finally {
    DI.register(TestScheduleTenancy).as(ScheduleTenancy);
  }
}
