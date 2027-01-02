import { AuthnThrottle } from '@spinajs/authn/throttle';
import type { ThrottleFlow, ThrottleKey } from '@spinajs/authn/contracts';
import type { ThrottleParams } from '@spinajs/authn-testing';
import type { Class, IContainer } from '@spinajs/di';
import { DbThrottleStore } from '@spinajs/throttle/db';

/** `AuthnThrottle` over the rows and limits of a test, with the row id of a key in reach. */
export class TestThrottle extends AuthnThrottle {
  constructor(
    public readonly Rows: DbThrottleStore,
    private readonly limits?: ThrottleParams,
  ) {
    super();
  }

  public override resolve(): void {
    this.Store = this.Rows;
    super.resolve();
  }

  protected override rules(params: Parameters<AuthnThrottle['rules']>[0]) {
    return super.rules(this.limits ?? params);
  }

  public rowKey(flow: ThrottleFlow, key: ThrottleKey): string {
    return this.Rows.rowKey(`authn.${flow}|${key.kind}|${key.value}`);
  }
}

/** A throttle of its own on the database of `container`. `params` replace `authn.throttle`, `type` is the class that keeps the rows. */
export async function throttleOn(container: IContainer, params?: ThrottleParams, type: Class<DbThrottleStore> = DbThrottleStore): Promise<TestThrottle> {
  const child = container.child();
  const rows = await child.resolve(type);
  if (params) Object.defineProperty(rows, 'ResetAfterSeconds', { value: params.resetAfterSeconds });
  return child.resolve(TestThrottle, [rows, params]);
}
