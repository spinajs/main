import { requestProxyTrust } from '@spinajs/http';
import type { IMiddlewareContext } from '@spinajs/http';
import type { Principal } from '@spinajs/principal';
import { isObjectLike } from '@spinajs/util';
import { requestHost } from './host.js';
import { principalsOf, readStore } from './principals.js';

export { hostOf } from './host.js';

/** What the tenant resolvers read: one shape for an HTTP request and for a socket handshake. */
export interface TenantRequestSource {
  /** Host name without the port, lower-cased. */
  readonly host: string | undefined;
  readonly headers: Readonly<Record<string, unknown>>;
  /** Route path parameters; empty for a socket handshake. */
  readonly params: Readonly<Record<string, unknown>>;
  readonly principal: Principal | undefined;
  /** The data of the session authn restored, when there is one. */
  readonly session: { get(key: string): unknown } | undefined;
}

export function isTenantRequestSource(value: unknown): value is TenantRequestSource {
  return isObjectLike(value) && isObjectLike(value.headers) && isObjectLike(value.params);
}

/** The principal authz established, else the one authn left, of a request or call store. */
export function principalOf(store: object): Principal | undefined {
  return principalsOf(store)[0];
}

function sessionOf(store: object): TenantRequestSource['session'] {
  const session = readStore(store, 'AuthnSession');
  const data = isObjectLike(session) ? session.data : undefined;
  return data instanceof Map ? data : undefined;
}

export function httpSource({ req, storage }: IMiddlewareContext): TenantRequestSource {
  return { host: requestHost(req, requestProxyTrust({ storage })), headers: req.headers, params: req.params, principal: principalOf(storage), session: sessionOf(storage) };
}
