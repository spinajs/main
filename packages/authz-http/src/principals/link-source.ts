import { DI, Injectable } from '@spinajs/di';
import { AUTHZ_FIELD_SCHEMAS, LinkResolver } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import type { Request } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';
import { Config } from '@spinajs/configuration';

import { PrincipalSource } from '../api.js';
import type { LinksConfig } from '../http-config.js';
import '../storage.js';
import { isValidInput } from './input.js';

export { LinkResolver };

/** The link principal when no LinkResolver is registered: it denies every check. */
export function deadLinkPrincipal(companion?: Principal): Principal {
  return Object.freeze({
    type: 'link',
    id: 'unresolved',
    authenticated: true,
    source: 'link',
    ...(companion ? { companions: Object.freeze([{ type: companion.type, id: companion.id }]) } : {}),
    ceiling: Object.freeze({ resources: Object.freeze([]), reason: 'link_invalid' }),
    attributes: Object.freeze({}),
  });
}

/**
 * A link token in the request (`authz.http.links`: query parameter, header or cookie, each
 * optional) replaces the principal the earlier sources found, which becomes its companion
 * (order 110, design §11.1, B38). PrincipalMiddleware runs it after the first-non-null sources.
 */
@Injectable(PrincipalSource)
export class LinkPrincipalSource extends PrincipalSource {
  public readonly name = 'link' as const;
  public readonly order = 110 as const;

  @Logger('authz-http')
  protected Log: Log;

  @Config('authz.http.links')
  protected Links: LinksConfig;

  @Config('authz.principals.companions', { defaultValue: 'allow' })
  protected Companions: 'allow' | 'refuse';

  // Warned once: any request can carry a token, so a warning per request would let anyone flood the log.
  private warned = false;

  public async authenticate(req: Request): Promise<Principal | null> {
    const token = this.token(req);
    if (token === undefined) {
      return null;
    }

    // The engine denies a principal with companions under 'refuse': the link then gives its own access only.
    const companion = this.Companions === 'refuse' ? undefined : req.storage?.Principal;
    // No link store holds a longer token, so the resolver is not asked.
    if (!(await isValidInput(AUTHZ_FIELD_SCHEMAS.linkToken, token))) {
      return deadLinkPrincipal(companion);
    }
    // Per call: RbacModel registers the resolver at the root domain's boot, after this source is built.
    const resolver = (await DI.RootContainer.resolveOptional(LinkResolver)) as LinkResolver | undefined;
    if (!resolver) {
      if (!this.warned) this.Log.warn('a request carries a share link token, but no LinkResolver is registered; links deny everything');
      this.warned = true;
      return deadLinkPrincipal(companion);
    }

    return resolver.principal(token, companion);
  }

  protected token(req: Request): string | undefined {
    // A links section the schema never saw (an app whose Configuration did not validate authz.http) yields no link principal.
    if (typeof this.Links !== 'object' || this.Links === null) return undefined;
    const { query, header, cookie } = this.Links;
    const pick = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : undefined);
    return (
      (query !== null ? pick(req.query?.[query]) : undefined) ??
      (header !== null ? pick(req.headers?.[header.toLowerCase()]) : undefined) ??
      (cookie !== null ? pick((req.signedCookies as Record<string, unknown> | undefined)?.[cookie] ?? (req.cookies as Record<string, unknown> | undefined)?.[cookie]) : undefined)
    );
  }
}
