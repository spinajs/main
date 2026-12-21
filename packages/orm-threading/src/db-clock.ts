import type { OrmDriver } from '@spinajs/orm';

/** Current time in epoch ms from the database clock, so replicas with skewed clocks agree on lock expiry. */
export function dbNowMs(driver: OrmDriver): Promise<number> {
  return driver.clock().epochMillis();
}
