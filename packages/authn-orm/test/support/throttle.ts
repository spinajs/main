import type { ThrottleFlow, ThrottleKey } from '@spinajs/authn/contracts';
import type { ThrottleParams } from '@spinajs/authn-testing';
import { PerChildInstance } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { DbThrottleStore } from '@spinajs/throttle/db';

import { DbAuthnThrottle } from '../../src/index.js';

/** `DbAuthnThrottle` with its rows, and the row id of a key, in reach of a test. */
@PerChildInstance()
export class TestThrottle extends DbAuthnThrottle {
  public declare Rows: DbThrottleStore;

  public rowKey(flow: ThrottleFlow, key: ThrottleKey): string {
    return this.Rows.rowKey(this.keyId(flow, key));
  }
}

/** A throttle of its own on the database of `container`. `params` replace `authn.throttle`, `rows` the class that keeps the rows. */
export async function throttleOn(container: IContainer, params?: ThrottleParams, rows: Class<DbThrottleStore> = DbThrottleStore): Promise<TestThrottle> {
  const child = container.child();
  const throttle = await child.resolve(TestThrottle, [params]);
  throttle.Rows = await child.resolve(rows);
  if (params) Object.defineProperty(throttle.Rows, 'ResetAfterSeconds', { value: params.resetAfterSeconds });
  return throttle;
}
