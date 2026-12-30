import { validateHeaderValue } from 'node:http';
import { headerFields } from '@spinajs/http';
import type { VaryValue } from '@spinajs/http';
import type { StoredResponseHeaders } from './response.js';

/** `static PerPrincipalReply = true`: the convention of a middleware whose reply depends on who asks (AuthzFieldsMiddleware). */
export const repliesPerPrincipal = (type: object): boolean => 'PerPrincipalReply' in type && type.PerPrincipalReply === true;

/** The members of a header that lists names, lower-cased. */
export const namesIn = (value: VaryValue): string[] => headerFields(value).map((name) => name.toLowerCase());

/** The names of the `Cache-Control` directives on a response, lower-cased and without their values. */
export const cacheDirectives = (res: StoredResponseHeaders): string[] => namesIn(res.getHeader('cache-control')).map((directive) => directive.split('=')[0]);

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
