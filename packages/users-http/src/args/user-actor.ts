import '@spinajs/authn-http';
import { Unauthenticated } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { Parameter, Route, RouteArgs, withProblemFields } from '@spinajs/http';
import type { IRouteArgsResult, IRouteCall, IRouteParameter, Request } from '@spinajs/http';

/** Route arg of {@link UserActor}. http resolves a route arg by its class name, so the name must not clash with another package's. */
@Injectable()
export class UserActorArg extends RouteArgs {
  // Below 0: a body or id its schema refuses answers first. Above `@FreshCredentials()` (-20): a caller refused here costs no password attempt.
  public Priority = -10;

  public async extract(callData: IRouteCall, _args: unknown[], _param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    const { Principal: principal, AuthnPrincipal: signedIn } = req.storage;
    if (principal?.authenticated === true && principal.type === 'user' && typeof principal.id === 'string' && principal.id !== '') {
      return { CallData: callData, Args: principal };
    }

    // A service principal of authz-http did not sign in through authn: 401, as authn-http answers it.
    if (signedIn?.authenticated !== true) {
      throw withProblemFields(new Unauthenticated('this route needs a signed-in user'), { error: 'unauthenticated' });
    }
    throw new Forbidden('this route acts for a signed-in user');
  }
}

/**
 * The principal of the signed-in user that calls the route, as the actor of AuthzAdmin commands, account guard checks and
 * audit entries. Refuses every other caller: 401 `unauthenticated` for one without a login, a service principal included,
 * 403 for a signed-in principal that is no user, such as an agent acting for one. `@CurrentUser()` gives the users row.
 */
export function UserActor(): ReturnType<typeof Route> {
  return Route(Parameter('UserActorArg'));
}
