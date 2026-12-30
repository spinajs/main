import { validateHeaderValue } from 'node:http';
import { RouteClientGone } from '@spinajs/http';
import type { IRouteOutcome } from '@spinajs/http';

/** `static PerPrincipalReply = true`: the convention of a middleware whose reply depends on who asks (AuthzFieldsMiddleware). */
export const repliesPerPrincipal = (type: object): boolean => 'PerPrincipalReply' in type && type.PerPrincipalReply === true;

/** A route the client left, or one a deadline answered in its place, leaves no reply to store. */
export async function runRoute(proceed: () => Promise<IRouteOutcome>): Promise<IRouteOutcome | undefined> {
  try {
    return await proceed();
  } catch (err) {
    if (err instanceof RouteClientGone) return undefined;
    throw err;
  }
}

/** Whether `setHeader` takes `value`; it throws on one it does not. */
export function isHeaderValue(name: string, value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    validateHeaderValue(name, value);
    return true;
  } catch {
    return false;
  }
}
