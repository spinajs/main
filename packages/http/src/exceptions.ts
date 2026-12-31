import { Exception } from '@spinajs/exceptions';
import type { IRouteOutcome } from './interfaces.js';

export class EntityTooLargeException extends Exception {}

/**
 * Controller-level registration failure (unresolved instance, missing router).
 * Thrown during startup — fail fast, do not start with broken controllers.
 */
export class ControllerRegistrationException extends Exception {}

/**
 * Route-level registration failure (unknown route type, unresolvable policy,
 * missing route member). Thrown during startup — fail fast.
 */
export class RouteRegistrationException extends Exception {}

/** The client closed the connection before the route answered; `beforeRoute` says the rest of the chain never ran. */
export class RouteClientGone extends Exception {
  public readonly beforeRoute: boolean;

  constructor(options: { beforeRoute: boolean }, message?: string) {
    super(message ?? (options.beforeRoute ? 'The client went away before the route ran' : 'The client went away before the route answered'));
    this.beforeRoute = options.beforeRoute;
  }
}

/**
 * The request was answered in place of the route (a `RequestDeadline` 504) while the route still runs: its outcome is
 * unknown, as when the client goes away mid-route.
 */
export class RouteAnsweredInPlace extends RouteClientGone {
  constructor() {
    super({ beforeRoute: false }, 'The request was answered in place of the route before the route answered');
  }
}

/**
 * For an `onAround`: the outcome of `proceed()`, or undefined when no reply of the route is left to look at, because the
 * client went away or the request was answered in place of the route. Any other error is thrown.
 */
export async function proceedUnlessGone(proceed: () => Promise<IRouteOutcome>): Promise<IRouteOutcome | undefined> {
  try {
    return await proceed();
  } catch (err) {
    if (err instanceof RouteClientGone) return undefined;
    throw err;
  }
}

/** The route does not take the request's content type, e.g. a raw-body route sent a body that a parser already read. */
export class UnsupportedMediaTypeException extends Exception {}

// Defined in @spinajs/exceptions so a package can throw it without depending on @spinajs/http.
export { CodedHttpException } from '@spinajs/exceptions';
export type { CodedErrorBody } from '@spinajs/exceptions';
