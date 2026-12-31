import { headerFields } from '@spinajs/http';
import type { VaryValue } from '@spinajs/http';
import type { StoredResponseHeaders } from './response.js';

/** `static PerPrincipalReply = true`: the convention of a middleware whose reply depends on who asks (AuthzFieldsMiddleware). */
export const repliesPerPrincipal = (type: object): boolean => 'PerPrincipalReply' in type && type.PerPrincipalReply === true;

/** The members of a header that lists names, lower-cased. */
export const namesIn = (value: VaryValue): string[] => headerFields(value).map((name) => name.toLowerCase());

/** The names of the `Cache-Control` directives on a response, lower-cased and without their values. */
export const cacheDirectives = (res: StoredResponseHeaders): string[] => namesIn(res.getHeader('cache-control')).map((directive) => directive.split('=')[0]);
