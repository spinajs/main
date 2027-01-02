import { Injectable } from '@spinajs/di';
import { ServerMiddleware } from '@spinajs/http';
import type { IMiddlewareContext } from '@spinajs/http';
import type { Principal } from '@spinajs/principal';

/** `x-test-user: <id>` signs the request in as authn-http does (`req.storage.AuthnPrincipal`). */
export const SIGNED_IN = 'x-test-user';
/** `x-test-anonymous: 1` leaves authz-http's anonymous principal in `req.storage.Principal`. */
export const AUTHZ_ANONYMOUS = 'x-test-anonymous';

const user = (id: string): Principal => ({ type: 'user', id, authenticated: true, source: 'test', attributes: {} });
const anonymous: Principal = { type: 'anonymous', id: 'anonymous', authenticated: false, source: 'anonymous', attributes: {} };

/** Order 5, authn-http's place, so the suites need neither auth package. Requests without the headers pass untouched. */
@Injectable(ServerMiddleware)
export class TestPrincipalMiddleware extends ServerMiddleware {
  constructor() {
    super();
    this.Order = 5;
  }

  public async onBefore({ req, storage }: IMiddlewareContext): Promise<void> {
    const id = req.headers[SIGNED_IN];
    if (typeof id === 'string' && id.length > 0) Object.assign(storage, { AuthnPrincipal: user(id) });
    if (req.headers[AUTHZ_ANONYMOUS] === '1') Object.assign(storage, { Principal: anonymous });
  }
}
