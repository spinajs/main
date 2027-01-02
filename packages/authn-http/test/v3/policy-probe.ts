import type { Class, IContainer } from '@spinajs/di';
import { BasePolicy } from '@spinajs/http';
import type { IController, IRoute, Request } from '@spinajs/http';

import { FreshAuthentication } from '../../src/v3/fresh-authentication.js';
import { FreshAuth, FreshMfaIfEnrolled, MfaSatisfied, PendingMfaEnrolment } from '../../src/v3/index.js';

/** The probe controller's base path (support/AuthnPolicyProbeController). */
export const POLICY_PROBE_PATH = 'authn-policy-probe';

// Routes resolve their policies from the root container; the policy suite keeps its services in a child container.
let suiteContainer: IContainer | null = null;

export function usePolicyContainer(container: IContainer | null): void {
  suiteContainer = container;
}

export class SuiteFreshAuth extends FreshAuth {
  public async execute(req: Request, action: IRoute, instance: IController): Promise<void> {
    if (suiteContainer) this.Fresh = await suiteContainer.resolve(FreshAuthentication);
    return super.execute(req, action, instance);
  }
}

abstract class SuitePolicy extends BasePolicy {
  protected abstract readonly Type: Class<BasePolicy>;

  public async execute(req: Request, action: IRoute, instance: IController): Promise<void> {
    await (await suiteContainer!.resolve(this.Type)).execute(req, action, instance);
  }
}

export class SuiteMfaSatisfied extends SuitePolicy {
  protected readonly Type = MfaSatisfied;
}

export class SuiteFreshMfaIfEnrolled extends SuitePolicy {
  protected readonly Type = FreshMfaIfEnrolled;
}

export class SuitePendingMfaEnrolment extends SuitePolicy {
  protected readonly Type = PendingMfaEnrolment;
}
