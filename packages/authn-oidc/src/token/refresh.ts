import { UnexpectedServerError } from '@spinajs/exceptions';
import type { OidcTokenEndpointAuth } from '../contracts.js';
import type { OidcHttpClient } from '../http/client.js';
import { isNonEmptyString, isPlainObject } from '../support.js';
import { clientAuth, optionalMembers } from './exchange.js';
import type { OidcTokenSet } from './exchange.js';

export interface RefreshGrant {
  readonly endpoint: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly auth: OidcTokenEndpointAuth;
  readonly refreshToken: string;
  readonly scopes?: readonly string[];
}

/** The provider refused a grant (RFC 6749 §5.2); `errorCodes` are Entra's AADSTS numbers. Carries no token. */
export class OidcGrantRefused extends Error {
  constructor(
    readonly error: string,
    readonly errorCodes: readonly number[],
  ) {
    super(`authn-oidc: the token endpoint refused the grant: ${error}`);
    this.name = 'OidcGrantRefused';
  }
}

const ERROR_CODE = /^[\x20-\x7e]{1,64}$/;
const MAX_TOKEN_LENGTH = 16_384;

/** `error_description` is left out: it can echo request data. */
export function grantRefusalOf(status: number, json: unknown): OidcGrantRefused | null {
  if ((status !== 400 && status !== 401) || !isPlainObject(json) || typeof json.error !== 'string' || !ERROR_CODE.test(json.error)) return null;
  const codes = Array.isArray(json.error_codes) ? json.error_codes.filter((c): c is number => Number.isSafeInteger(c)) : [];
  return new OidcGrantRefused(json.error, codes);
}

/** RFC 6749 §6. Entra rotates the refresh token on every use; the caller stores the new one. */
export async function refreshTokens(http: OidcHttpClient, g: RefreshGrant): Promise<OidcTokenSet> {
  const form: Record<string, string> = { grant_type: 'refresh_token', refresh_token: g.refreshToken, ...(g.scopes && g.scopes.length > 0 ? { scope: g.scopes.join(' ') } : {}) };
  const headers = clientAuth(g, form);
  const { status, json } = await http.postForm(g.endpoint, form, headers);
  const refused = grantRefusalOf(status, json);
  if (refused) throw refused;
  if (status !== 200 || !isPlainObject(json)) throw new UnexpectedServerError(`authn-oidc: the token endpoint answered HTTP ${status} to a refresh`);
  const { access_token: accessToken, token_type: tokenType } = json;
  if (typeof tokenType !== 'string' || tokenType.toLowerCase() !== 'bearer' || !isNonEmptyString(accessToken) || accessToken.length > MAX_TOKEN_LENGTH) {
    throw new UnexpectedServerError('authn-oidc: the token endpoint answered no Bearer access token to a refresh');
  }
  return { accessToken, ...optionalMembers(json) };
}
