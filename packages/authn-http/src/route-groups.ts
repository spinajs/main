import { Configuration, resolveNamedService } from '@spinajs/configuration';
import { Autoinject, Container, NewInstance } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { BasePolicy } from '@spinajs/http';
import type { IController, IRoute, MountCondition, Request } from '@spinajs/http';
import { MFA_POLICY_SERVICE } from '@spinajs/authn';
import '@spinajs/authn/register-schema';
import { MfaEnrolmentService, MfaPolicy } from '@spinajs/authn/contracts';

/** True while every one of `services` is registered. */
export const registered =
  (...services: Class<unknown>[]): MountCondition =>
  (container) =>
    services.every((service) => container.hasRegistered(service));

/**
 * True while login asks for the step of the registered MfaEnrolmentService. A factor enrolled there that login never
 * asks for would only look like a second factor.
 */
export const mfaEnrolmentOn: MountCondition = async (container) => {
  if (!container.hasRegistered(MfaEnrolmentService)) return false;
  const enrolment = await container.resolve(MfaEnrolmentService);
  const policy = await resolveNamedService(container, 'authn.mfa.policy.service', MfaPolicy, MFA_POLICY_SERVICE);
  return enrolment.enabled((await policy.steps()).values());
};

/**
 * `@MountWhen` for one route of a mounted controller, asked on each request: while `condition` does not hold, the route
 * answers as a path no route serves. The first policy of its group, so an anonymous caller hears that 404 and no 401.
 */
@NewInstance()
export class RouteOn extends BasePolicy {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Autoinject(Configuration)
  protected Config!: Configuration;

  constructor(protected readonly condition: MountCondition) {
    super();
  }

  public isEnabled(_action: IRoute, _instance: IController): boolean {
    return true;
  }

  public async execute(_req: Request, _action: IRoute, _instance: IController): Promise<void> {
    // The error NotFoundMiddleware gives for an unknown path.
    if (!(await this.condition(this.Container, this.Config))) throw new ResourceNotFound('Route not found');
  }
}
