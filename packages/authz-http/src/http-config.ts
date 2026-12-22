import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { serviceTokenField } from '@spinajs/authz';
import { rateLimitsSchema } from '@spinajs/http';
import type { IRateLimitSettings } from '@spinajs/http';

import { AUTHZ_HTTP_RATE_LIMITED_ROUTES, AUTHZ_HTTP_RATE_LIMITS } from './rate-limit/index.js';

/** One `authz.http.services` entry as configured. */
export interface ServiceEntry {
  readonly name: string;
  readonly header: string;
  /** Several for rotation. */
  readonly token: string | readonly string[];
  readonly attributes?: Readonly<Record<string, unknown>>;
  /** Default true. False: the principal holds its permissions but fails `IsAuthenticated` and `@Access` without `@AllowAnonymous`. */
  readonly authenticated?: boolean;
}

/** A service entry as ServicePrincipalSource matches it. */
export interface ServicePrincipalConfig {
  readonly name: string;
  /** Lower-cased: node lower-cases the names of `req.headers`. */
  readonly header: string;
  readonly tokens: readonly string[];
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly authenticated: boolean;
}

export interface LinksConfig {
  readonly query: string | null;
  readonly header: string | null;
  readonly cookie: string | null;
}

/** `authz.http.*` as AUTHZ_HTTP_CONFIGURATION_SCHEMA leaves it: every key set. */
export interface AuthzHttpConfig {
  readonly services: readonly ServiceEntry[];
  readonly explainRoute: { readonly enabled: boolean; readonly permission: string };
  /** `GET /authz/decisions/:id/explain`; allowed in production. */
  readonly decisionsRoute: { readonly enabled: boolean; readonly permission: string };
  readonly links: LinksConfig;
  /** The domain GET /user/access, POST /user/access/checks and the explain route answer for. */
  readonly access: { readonly domain: string };
  /** The domain whose AuthzAdmin the authz-http-admin routes use. */
  readonly admin: { readonly domain: string; readonly basePath: string };
  /** GET /user/access/events: past `maxStreamsPerPrincipal` open streams of one principal, the oldest is closed. */
  readonly events: { readonly maxStreamsPerPrincipal: number };
  /** A route with no `@Access`, `@Policy`, `@AllowAnonymous` or `@Public` on it or its class: logged once at boot, stops the server, or ignored. */
  readonly unguardedRoutes: 'warn' | 'throw' | 'off';
  /** Targets of WebhookChangeSink; empty: it posts nothing. */
  readonly webhooks: readonly { readonly url: string; readonly secret: { readonly secret: string }; readonly timeoutMs: number }[];
  /** The @RateLimit settings of the checks, events, explain and decisions routes; false: no limit. */
  readonly rateLimit: Readonly<Record<keyof typeof AUTHZ_HTTP_RATE_LIMITS, Readonly<Partial<IRateLimitSettings>> | false>>;
}

const nonEmpty = { type: 'string', minLength: 1 };
// A longer header never authenticates (ServicePrincipalSource), so a longer token is refused at boot.
const serviceToken = { type: 'string', minLength: 1, maxLength: serviceTokenField.maxLength };
// One type list, not an anyOf with a null branch: coerceTypes would turn '' into null there and accept it.
const nullableName = { type: ['string', 'null'], minLength: 1 };

export const AUTHZ_HTTP_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-http.configuration.schema.json',
  $configurationModule: 'authz.http',
  description: 'HTTP authorization configuration (authz.http.*)',
  type: 'object',
  properties: {
    services: {
      type: 'array',
      default: [],
      items: {
        type: 'object',
        required: ['name', 'header', 'token'],
        properties: {
          name: nonEmpty,
          header: nonEmpty,
          token: { anyOf: [serviceToken, { type: 'array', minItems: 1, items: serviceToken }] },
          attributes: { type: 'object', default: {} },
          authenticated: { type: 'boolean', default: true },
        },
      },
    },
    explainRoute: {
      type: 'object',
      default: {},
      properties: { enabled: { type: 'boolean', default: false }, permission: { ...nonEmpty, default: 'authz:explain' } },
    },
    decisionsRoute: {
      type: 'object',
      default: {},
      properties: { enabled: { type: 'boolean', default: false }, permission: { ...nonEmpty, default: 'authz:replay' } },
    },
    links: {
      type: 'object',
      default: {},
      properties: { query: { ...nullableName, default: 'link' }, header: { ...nullableName, default: 'X-Authz-Link' }, cookie: { ...nullableName, default: null } },
    },
    access: { type: 'object', default: {}, properties: { domain: { ...nonEmpty, default: 'root' } } },
    // basePath equals the @BasePath default of authz-http-admin's controller, which the routes take before configuration loads.
    admin: { type: 'object', default: {}, properties: { domain: { ...nonEmpty, default: 'root' }, basePath: { ...nonEmpty, default: 'authz' } } },
    events: { type: 'object', default: {}, properties: { maxStreamsPerPrincipal: { type: 'integer', minimum: 1, default: 5 } } },
    unguardedRoutes: { type: 'string', enum: ['warn', 'throw', 'off'], default: 'warn' },
    rateLimit: rateLimitsSchema(AUTHZ_HTTP_RATE_LIMITS, AUTHZ_HTTP_RATE_LIMITED_ROUTES),
    webhooks: {
      type: 'array',
      default: [],
      items: {
        type: 'object',
        required: ['url', 'secret'],
        propertyNames: { enum: ['url', 'secret', 'timeoutMs'] },
        properties: {
          url: { type: 'string', pattern: '^https?://[^\\s]+$' },
          secret: { type: 'object', propertyNames: { enum: ['secret'] }, required: ['secret'], properties: { secret: { type: 'string', minLength: 1 } } },
          timeoutMs: { type: 'integer', minimum: 1, maximum: 60000, default: 2000 },
        },
      },
    },
  },
};

registerConfigurationSchemaAtImport(AUTHZ_HTTP_CONFIGURATION_SCHEMA);

@Injectable(Bootstrapper)
export class AuthzHttpConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUTHZ_HTTP_CONFIGURATION_SCHEMA);
  }
}

/** The configured services as ServicePrincipalSource matches them. */
export function servicePrincipals(services: readonly ServiceEntry[]): ServicePrincipalConfig[] {
  // The schema requires a name; a nameless entry from an unvalidated configuration must not authenticate.
  return services.filter((s) => typeof s.name === 'string' && s.name !== '').map((s) => ({
    name: s.name,
    header: s.header.toLowerCase(),
    tokens: typeof s.token === 'string' ? [s.token] : s.token,
    attributes: Object.freeze({ ...(s.attributes ?? {}) }),
    authenticated: s.authenticated !== false,
  }));
}
