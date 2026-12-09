import { AuthzContributor } from '@spinajs/authz';
import { ACCESS_SLOT, SlotAccessContributor, SlotAccessPolicy } from '@spinajs/authz-http';
import type { SlotSettings } from '@spinajs/authz-http';
import { Config } from '@spinajs/configuration';
import { Injectable, NewInstance, Singleton } from '@spinajs/di';
import type { Principal } from '@spinajs/authz';
import { AuthenticationFailed, CodedHttpException, Forbidden } from '@spinajs/exceptions';
import { Policy } from '@spinajs/http';
import type { IController, IRoute, Request } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';

import { TELEMETRY_SERVICE } from '../service-token.js';

/** The slot value that checks `telemetry.auth.permissions.<endpoint>` through authz. */
export const TELEMETRY_ACCESS_SLOT = ACCESS_SLOT;

const isTelemetryService = (p: Principal | undefined) => p?.type === 'service' && p.id === TELEMETRY_SERVICE && p.source === 'service';

const REFUSAL_STATUSES = new Set([401, 403]);

function isRefusal(err: unknown): boolean {
  return err instanceof AuthenticationFailed || err instanceof Forbidden || (err instanceof CodedHttpException && REFUSAL_STATUSES.has(err.status));
}

/**
 * Guards one telemetry endpoint by its slot `telemetry.auth.policies.<endpoint>` ({@link SlotAccessPolicy}). An
 * endpoint whose `telemetry.endpoints.<endpoint>.enabled` is false answers 404 to everyone and needs no slot. The
 * unauthenticated `service:telemetry` of the scrape token reaches the permission check of an `'AccessPolicy'` slot.
 */
@NewInstance()
export class TelemetryAccessPolicy extends SlotAccessPolicy {
  protected readonly module = 'telemetry';

  @Logger('Security')
  protected Log: Log;

  @Config('telemetry.endpoints', { defaultValue: {} })
  protected Endpoints: Record<string, { enabled?: boolean } | undefined>;

  @Config('telemetry.auth.policies', { defaultValue: {} })
  protected Policies: Record<string, string>;

  @Config('telemetry.auth.permissions', { defaultValue: {} })
  protected Permissions: Record<string, string | string[]>;

  @Config('telemetry.auth.domain', { defaultValue: 'root' })
  protected Domain: string;

  @Config('telemetry.auth.skipInDevelopment')
  protected SkipInDevelopment: unknown;

  @Config('configuration.isProduction')
  protected IsProduction: unknown;

  @Config('telemetry.endpoints', { defaultValue: {} })
  protected Endpoints: Record<string, { enabled?: boolean } | undefined>;

  protected admitsUnauthenticated(req: Request): boolean {
    return isTelemetryService(req.storage.Principal);
  }

  /**
   * Whether the slot admits the request, for a route that answers everyone and shows more to some.
   * Every refusal, and any other error of the check, reads as false: the route still answers. An error
   * that is not a 401/403 refusal is logged, since it hides the detail from callers who hold the permission.
   */
  public async admits(req: Request, route: IRoute, controller: IController): Promise<boolean> {
    if (!this.isEnabled(route, controller)) return true;
    try {
      await this.execute(req, route, controller);
      return true;
    } catch (err) {
      if (!isRefusal(err)) {
        this.Log.warn(err instanceof Error ? err : new Error(String(err)), 'telemetry %s: the check failed, so the caller sees the status only', this.endpoint);
      }
      return false;
    }
  }

  protected slotSettings(): SlotSettings {
    return { policies: this.Policies, permissions: this.Permissions, domain: this.Domain, skipInDevelopment: this.SkipInDevelopment, isProduction: this.IsProduction, endpoints: this.Endpoints };
  }
}

/** Guards a route by the telemetry slot `telemetry.auth.policies.<endpoint>`. */
export function TelemetryAccess(endpoint: string) {
  return Policy(TelemetryAccessPolicy, endpoint);
}

/**
 * The permissions of telemetry's `'AccessPolicy'` slots, for the boot checks of `telemetry.auth.domain`.
 * A root singleton, so a domain container that resolves it still reads the slots TelemetryAccessPolicy enforces.
 */
@Injectable(AuthzContributor)
@Singleton()
export class TelemetryAccessContributor extends SlotAccessContributor {
  protected readonly module = 'telemetry';

  @Config('telemetry.auth.domain', { defaultValue: 'root' })
  protected Domain: string;

  @Config('telemetry.auth.policies', { defaultValue: {} })
  protected Policies: Record<string, string>;

  @Config('telemetry.auth.permissions', { defaultValue: {} })
  protected Permissions: Record<string, string | string[]>;

  protected slotSettings() {
    return { policies: this.Policies, permissions: this.Permissions, domain: this.Domain };
  }
}
