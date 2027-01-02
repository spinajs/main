import { AsyncService, Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { AuthenticationFailed } from '@spinajs/exceptions';
import { BasePolicy, resolveConfiguredTypes } from '@spinajs/http';
import type { IController, IRoute, Request } from '@spinajs/http';
import { audienceOf } from '../audience.js';
import type { SwaggerDocsAccess } from '../interfaces.js';

/**
 * Decides who may read the API documentation.
 * `http.swagger.access` picks everyone, signed-in users, or the callers a policy of the app admits.
 */
export class SwaggerAccessPolicy extends AsyncService implements BasePolicy {
  @Config('http.swagger.access')
  protected Access!: SwaggerDocsAccess;

  @Autoinject(Container)
  protected Container!: IContainer;

  private named?: BasePolicy;

  // DI calls resolve() only on a service, so this is an AsyncService and no BasePolicy subclass: a name that matches no
  // policy fails the boot, not the first request.
  public async resolve(): Promise<void> {
    await super.resolve();
    if (typeof this.Access === 'string') return;

    const [{ type }] = resolveConfiguredTypes('http.swagger.access.policy', BasePolicy, [this.Access.policy], this.Container);
    this.named = await this.Container.resolve(type);
  }

  // Not the named policy's answer: http opens a route whose only policy is disabled, and the app asked for a guard.
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: Request, route: IRoute, controller: IController): Promise<void> {
    if (this.named) return this.named.execute(req, route, controller);
    if (this.Access !== 'public' && audienceOf(req.storage) !== 'signed-in') {
      throw new AuthenticationFailed('the API documentation needs a signed-in user');
    }
  }
}
