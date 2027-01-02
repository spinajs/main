import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { serviceTokenField } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { strictHeader } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { timingSafeEqualDigest } from '@spinajs/util/crypto';

import { PrincipalSource } from '../api.js';
import type { ServiceEntry } from '../http-config.js';

/**
 * `service:<name>` for a request whose configured header carries one of the service's tokens
 * (`authz.http.services`, design §11.1). Runs before the authn principal (order 40 < 50), so a
 * configured service header wins over any authn credential. A wrong token yields nothing: the
 * header may be one other credentials share.
 */
@Injectable(PrincipalSource)
export class ServicePrincipalSource extends PrincipalSource {
  public readonly name = 'service';
  public readonly order = 40;

  @Config('authz.http.services')
  protected Services: readonly ServiceEntry[];

  public async authenticate(req: Request): Promise<Principal | null> {
    for (const { name, header, token, attributes, authenticated } of this.Services) {
      const presented = strictHeader(req, header, { maxLength: serviceTokenField.maxLength });
      if (presented === undefined) {
        continue;
      }

      // Every token is compared, matched or not.
      const matches = (typeof token === 'string' ? [token] : token).map((t) => timingSafeEqualDigest(presented, t));
      if (matches.includes(true)) {
        return Object.freeze({ type: 'service', id: name, authenticated, source: 'service', attributes: Object.freeze({ ...attributes }) });
      }
    }

    return null;
  }
}
