import { DI } from '@spinajs/di';
import { ScheduleTenancy } from '../../src/index.js';
import type { ScheduleVisibility } from '../../src/index.js';

/** What the double answers; reset, it answers what NoScheduleTenancy answers. */
export const testTenancy: { tenants: string[]; visibility: ScheduleVisibility } = {
  tenants: [],
  visibility: { kind: 'none' },
};

export function resetTestTenancy(): void {
  testTenancy.tenants = [];
  testTenancy.visibility = { kind: 'none' };
}

// DI keeps a registration for the rest of the process and the last one wins: every file that needs a tenant source
// shares this one double, so two doubles in two files cannot silence each other.
class TestScheduleTenancy extends ScheduleTenancy {
  public activeTenants(): Promise<readonly string[]> {
    return Promise.resolve([...testTenancy.tenants]);
  }

  public visibility(): ScheduleVisibility {
    return testTenancy.visibility;
  }
}
DI.register(TestScheduleTenancy).as(ScheduleTenancy);
