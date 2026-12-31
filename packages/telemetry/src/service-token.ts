import type { Principal } from '@spinajs/authz';
import { PrincipalSource } from '@spinajs/authz-http';
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import type { Request } from '@spinajs/http';
import { timingSafeEqualDigest } from '@spinajs/util/crypto';

/** The service principal `telemetry.auth.token` authenticates: `service:telemetry`. */
export const TELEMETRY_SERVICE = 'telemetry';

// Not authenticated: the token reads the telemetry endpoints and no `IsAuthenticated` route of the app.
const SCRAPER: Principal = Object.freeze({ type: 'service', id: TELEMETRY_SERVICE, authenticated: false, source: 'service', attributes: Object.freeze({}) });

// A reference is never a token.
const REFERENCE = /^[a-zA-Z0-9-]+:\/\//;

/**
 * `service:telemetry` for a request that carries `telemetry.auth.token` in `x-metrics-token` or as
 * `Authorization: Bearer <token>`, the only form stock Prometheus sends. An empty token admits nobody.
 */
@Injectable(PrincipalSource)
export class TelemetryTokenSource extends PrincipalSource {
  public readonly name = 'telemetry-token';
  public readonly order = 40;

  @Config('telemetry.auth.token')
  protected Token: string;

  public async authenticate({ headers }: Request): Promise<Principal | null> {
    const token = this.Token;
    if (typeof token !== 'string' || !token || REFERENCE.test(token)) return null;
    return this.matches(headers['x-metrics-token'], token) || this.matches(headers.authorization, `Bearer ${token}`) ? SCRAPER : null;
  }

  // The whole value, not parseBearer(): a configured token may hold characters outside the b64token grammar.
  private matches(presented: unknown, expected: string): boolean {
    return typeof presented === 'string' && timingSafeEqualDigest(presented, expected);
  }
}
