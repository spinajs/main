import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import { InvalidArgument, InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import { DEFAULT_IPV6_PREFIX, throttleIp } from '@spinajs/util';
import { DataValidator } from '@spinajs/validation';
import type { IValidationError } from '@spinajs/validation';

import { Middleware } from '../decorators.js';
import { RouteMiddleware } from '../interfaces.js';
import type { IController, IDocumentedAnswer, IMiddlewareContext, IRoute, IRouteMiddlewareDoc, MiddlewareStage, Response } from '../interfaces.js';
import { answerDocOf, quietRateLimitAnswer, rateLimitAnswer, rateLimitHeadersDoc, retryAfterDoc, retryAfterSeconds, setRateLimitHeaders, tooManyRequests, tooManyRequestsDoc } from './rate-limit-answer.js';
import { ThrottleStore } from './Throttle.js';
import { IdempotencyScopePart, idempotencyScopeParts } from '../idempotency/scope-part.js';

/** What one request is counted against: its client address, its authenticated principal, or its tenant. */
export type RateLimitKey = 'ip' | 'principal' | 'tenant';

export interface IRateLimitSettings {
  limit: number;
  windowSeconds: number;
  by?: RateLimitKey;
  /** Read from config (or `default`), it wins over the decorator's `headers`. */
  headers?: boolean;
}

/** Settings with their defaults filled in; `headers` stays optional, so a table of defaults need not name it. */
export type RateLimitDefault = Required<Pick<IRateLimitSettings, 'limit' | 'windowSeconds' | 'by'>> & { headers?: boolean };

/**
 * The `headers` the routes of a configured limit declare in code. `false`: they never send `X-RateLimit-*`, and
 * `headers` is no configurable key. `true`: they send them unless the config says otherwise. Unset: the config decides.
 */
export interface RateLimitSchemaOptions {
  headers?: boolean;
}

export interface IRateLimitOptions {
  /**
   * Config path read once when the route is mounted: an IRateLimitSettings object (merged over `default`), or `false` =
   * this route has no limit, not even a global `http.routes.middlewares` one. `{ limit: 0 }` closes the route instead.
   * `config: false` itself (no other option) declares the route unlimited in code: on a route, it also takes the
   * controller's `@RateLimit` off that route.
   */
  config?: string | false;
  /** Used when `config` is absent or the key is not set. Required when `config` is given. */
  default?: IRateLimitSettings;
  /** Inline settings when no config is used. */
  limit?: number;
  windowSeconds?: number;
  by?: RateLimitKey;
  /**
   * The throttled answer. Default: the 429 E_TOO_MANY_REQUESTS body. It sets its own headers (e.g. Retry-After). A
   * closed route (`limit: 0`) passes `windowSeconds`.
   */
  answer?: (retryAfterSeconds: number) => Response;
  /**
   * true: send the X-RateLimit-* headers on every counted response, and set Retry-After on the throttled one next to
   * `answer`. Default false: the default 429 carries only its own Retry-After, and an `answer` decides. A configured
   * `headers` wins over this one; `false` also keeps `headers` out of the keys the config may set.
   */
  headers?: boolean;
  /**
   * Custom counting key for this route (e.g. a session handle); undefined falls back to `by`. Prefixed with the route
   * key. A key read from the request limits per value the client sends, so a client that varies it is never limited:
   * derive it from server-validated state, or keep an ip limit next to it. Stored in clear: hash secrets, with an HMAC
   * keyed by a server secret for low-entropy values (login names, emails).
   */
  key?: (ctx: IMiddlewareContext) => string | undefined;
  /**
   * true: the request's tenant stays out of this route's key, so one client is counted once across tenants. For what
   * all tenants share, such as sign-in against accounts that are not per tenant.
   * Code only: a configured limit cannot set it. `by` still decides the subject.
   */
  shared?: boolean;
}

interface IPrincipalLike {
  type?: unknown;
  id?: unknown;
  authenticated?: unknown;
}

const SETTINGS_KEYS = ['limit', 'windowSeconds', 'by', 'headers'];
const OPTION_KEYS = ['config', 'default', 'limit', 'windowSeconds', 'by', 'answer', 'headers', 'key', 'shared'];

// The types do not hold for options given in JSON config, and `number` admits NaN, Infinity, 1.5 and -1.
const SETTINGS_PROPERTIES = {
  limit: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  windowSeconds: { type: 'number', exclusiveMinimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  by: { enum: ['ip', 'principal', 'tenant'] },
  // not type: 'boolean': a coercing validator would pass 0, 1 and 'false'
  headers: { enum: [true, false] },
};

/** The keys a configured limit (or `default`) may set: `headers` only where the route has not ruled it out in code. */
const settingsKeys = (opts?: RateLimitSchemaOptions): readonly string[] => (opts?.headers === false ? SETTINGS_KEYS.filter((k) => k !== 'headers') : SETTINGS_KEYS);

const settingsObject = (keys: readonly string[]) => ({
  type: 'object',
  // propertyNames, not additionalProperties: removeAdditional would drop a misspelt key without a word.
  propertyNames: { enum: [...keys] },
  properties: Object.fromEntries(keys.map((k) => [k, SETTINGS_PROPERTIES[k as keyof typeof SETTINGS_PROPERTIES]])),
});

// `http.rateLimit.` is a strict prefix (config/http.ts): these are validated without type coercion.
const SETTINGS_SCHEMA = { $id: 'http.rateLimit.settings', ...settingsObject(SETTINGS_KEYS) };
const COMPLETE_SETTINGS_SCHEMA = { ...SETTINGS_SCHEMA, $id: 'http.rateLimit.completeSettings', required: ['limit', 'windowSeconds'] };

const OPTIONS_SCHEMA = {
  $id: 'http.rateLimit.options',
  type: 'object',
  propertyNames: { enum: OPTION_KEYS },
  properties: {
    config: { anyOf: [{ const: false }, { type: 'string', minLength: 1 }] },
    default: settingsObject(SETTINGS_KEYS),
    limit: SETTINGS_PROPERTIES.limit,
    windowSeconds: SETTINGS_PROPERTIES.windowSeconds,
    by: SETTINGS_PROPERTIES.by,
    headers: SETTINGS_PROPERTIES.headers,
    answer: { instanceof: 'Function' },
    key: { instanceof: 'Function' },
    shared: { enum: [true, false] },
  },
  allOf: [
    { if: { type: 'object', required: ['config'], properties: { config: { type: 'string' } } }, then: { required: ['default'] } },
    // the route ruled `headers` out in code: no default may bring it back
    {
      if: { type: 'object', required: ['headers'], properties: { headers: { const: false } } },
      then: { properties: { default: { type: 'object', propertyNames: { enum: SETTINGS_KEYS.filter((k) => k !== 'headers') } } } },
    },
  ],
};

type Refusal = new (message: string) => Error;

function describe(error: IValidationError, label: string): string {
  const at = label + error.instancePath.replace(/\//g, '.');
  const unknownKey = error.propertyName ?? (error.params as { propertyName?: string }).propertyName;
  if (unknownKey !== undefined) return `${at} has unknown key ${unknownKey}`;
  if (error.keyword === 'required') return `${at} is missing ${String((error.params as { missingProperty?: string }).missingProperty)}`;
  return `${at} ${error.message ?? `fails ${error.keyword} ${JSON.stringify(error.params)}`}`;
}

/**
 * The JSON schema of one configured limit (`<package>.rateLimit.<name>`, read by `@RateLimit({ config })`): settings merged
 * over `defaults`, or `false` for none. Schema only: the middleware checks the value again when the route mounts.
 * `opts.headers: false` (the route's own `@RateLimit({ headers: false })`) leaves `headers` out of the accepted keys.
 */
export function rateLimitSchema(defaults: Readonly<IRateLimitSettings>, route: string, opts?: RateLimitSchemaOptions): Record<string, unknown> {
  const keys = settingsKeys(opts);
  return {
    default: { ...defaults },
    description: `The limit of ${route}: { ${keys.join(', ')} } merged over the default, or false for none.`,
    anyOf: [{ enum: [false] }, settingsObject(keys)],
  };
}

/** The shipped limit of each configured route group of a package, by name. */
export type RateLimitDefaults<N extends string = string> = Readonly<Record<N, RateLimitDefault>>;

/**
 * The JSON schema of a package's `rateLimit` object: one {@link rateLimitSchema} entry per name in `defaults` (with
 * `opts`), an unknown name refused.
 */
export function rateLimitsSchema<N extends string>(defaults: RateLimitDefaults<N>, routes: Readonly<Record<N, string>>, description?: string, opts?: RateLimitSchemaOptions) {
  return {
    type: 'object',
    default: {},
    propertyNames: { enum: Object.keys(defaults) },
    properties: Object.fromEntries((Object.keys(defaults) as N[]).map((name) => [name, rateLimitSchema(defaults[name], routes[name], opts)])),
    description: description ?? `Per-route @RateLimit settings: { ${settingsKeys(opts).join(', ')} } over the shipped default, or false for no limit.`,
  };
}

/**
 * A `@RateLimit` factory over the config keys `<root>.<name>`, each over `defaults[name]`. A route takes no `headers`
 * of its own. `opts.headers: false` keeps `headers` off every route of the factory and, passed to
 * {@link rateLimitsSchema} too, out of the schema; `true` only sends them unless the config says otherwise.
 */
export function configuredRateLimit<N extends string>(root: string, defaults: RateLimitDefaults<N>, opts: RateLimitSchemaOptions = {}) {
  return (name: N, options: Pick<IRateLimitOptions, 'answer' | 'key' | 'shared'> = {}): ReturnType<typeof RateLimit> => RateLimit({ ...options, config: `${root}.${name}`, default: defaults[name], ...(opts.headers !== undefined ? { headers: opts.headers } : {}) });
}

/** A marked `answer`, with the headers `onBefore` sets on `res` next to it when the route sends `X-RateLimit-*`. */
function customAnswerDoc(answer: unknown, closed: boolean, headers: boolean): Record<string, IDocumentedAnswer> | undefined {
  const doc = answerDocOf(answer);
  if (!doc) return undefined;
  const sent = { ...(doc.retryAfter || (headers && !closed) ? retryAfterDoc() : {}), ...(headers ? rateLimitHeadersDoc(closed) : {}) };
  return { [String(doc.status)]: { description: doc.description, ...(doc.type !== undefined ? { type: doc.type } : {}), ...(Object.keys(sent).length > 0 ? { headers: sent } : {}) } };
}

/** A configured value as written: a string quoted, so `"48"` does not read as the number 48. */
function shown(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  try {
    return JSON.stringify(value) ?? typeof value;
  } catch {
    return typeof value;
  }
}

const defined = (settings: Partial<IRateLimitSettings>): Partial<IRateLimitSettings> => Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined));

/** The declaration `@RateLimit({ config: false })`. */
function isDeclaredOff(m: { Type: unknown; Options?: unknown[] }): boolean {
  const type = m.Type as { prototype?: unknown } | undefined;
  const isRateLimit = type === RateLimitMiddleware || (typeof type === 'function' && type.prototype instanceof RateLimitMiddleware);
  const options = m.Options?.[0] as IRateLimitOptions | undefined;
  return isRateLimit && m.Options?.length === 1 && typeof options === 'object' && options !== null && options.config === false;
}

/**
 * A fixed-window limit on one route, counted in the {@link ThrottleStore} `ThrottleMiddleware` uses. Each route keeps
 * its own counter, keyed by the method and the mounted path, the limit and the window, so two `@RateLimit`s on a
 * route (a burst and a sustained limit) count apart.
 *
 * `by: 'principal'` counts the authenticated principal (`req.storage.Principal` from authz-http, else
 * `req.storage.AuthnPrincipal`); an anonymous request is counted per address. `by: 'tenant'` counts the request's
 * tenant, the `IdempotencyScopePart` part written `tenant:<id>` (`@spinajs/tenancy-http` registers it); a request with
 * no tenant is counted per address.
 *
 * Any other subject is preceded in the key by that tenant part, so tenants never share a counter; `shared: true` leaves
 * it out. No other `IdempotencyScopePart` part enters a rate-limit key: a limit per one of the application's own values
 * is a `key`.
 *
 * Registered as `RouteMiddleware`, so `http.routes.middlewares: [{ service: 'RateLimitMiddleware', options: [600, 60] }]`
 * gives every route its own limit.
 */
@NewInstance()
@Injectable(RouteMiddleware)
export class RateLimitMiddleware extends RouteMiddleware {
  // right after the policy gate, before the route's other middlewares spend anything on the request
  public override readonly Stage: MiddlewareStage = 'outer';

  @Autoinject(ThrottleStore)
  protected Store!: ThrottleStore;

  @Autoinject(Configuration)
  protected Configuration!: Configuration;

  @Autoinject(DataValidator)
  protected Validator!: DataValidator;

  @Autoinject(Array.ofType(IdempotencyScopePart))
  protected ScopeParts?: IdempotencyScopePart[];

  @Config('http.throttle.ipv6Prefix', { defaultValue: DEFAULT_IPV6_PREFIX })
  protected Ipv6Prefix: unknown;

  protected readonly options: Readonly<IRateLimitOptions>;

  /** false: the config turned the limit off. */
  private settings?: RateLimitDefault | false;
  private base?: RateLimitDefault;
  private route = '';
  private routeBase = '';
  private prefix = DEFAULT_IPV6_PREFIX;
  /** The root of the configured limit is branched (a tenant may have its own): read on every request. */
  private perRequest = false;
  /** Checked settings per configured value object, for a limit read on every request. */
  private readonly perValue = new WeakMap<object, RateLimitDefault | false>();

  constructor(limit: number, windowSeconds: number, by?: RateLimitKey);
  constructor(options: IRateLimitOptions);
  constructor(limitOrOptions: number | IRateLimitOptions, windowSeconds?: number, by: RateLimitKey = 'ip') {
    super();
    this.options = typeof limitOrOptions === 'object' && limitOrOptions !== null ? { ...limitOrOptions } : { limit: limitOrOptions, windowSeconds, by };
  }

  /** The effective settings once the route is mounted; before that, the ones written in code. */
  public get limit(): number {
    return this.current().limit as number;
  }

  public get windowSeconds(): number {
    return this.current().windowSeconds as number;
  }

  public get by(): RateLimitKey {
    return this.current().by ?? 'ip';
  }

  public override isEnabled(route: IRoute, _controller: IController): boolean {
    // A route declared unlimited drops the controller's limit; the global floor is dropped by the declaration itself.
    if (this.options.config !== false && (route?.Middlewares ?? []).some(isDeclaredOff)) return false;
    try {
      return this.resolveSettings() !== false;
    } catch {
      // mounted, so onRegister refuses the route with the error and the route's name
      return true;
    }
  }

  public onRegister(route: IRoute, path: string): void {
    const settings = this.resolveSettings();
    if (settings === false) return;

    const prefix = this.Ipv6Prefix ?? DEFAULT_IPV6_PREFIX;
    if (!Number.isInteger(prefix) || (prefix as number) < 16 || (prefix as number) > 128) {
      throw new InvalidOption(`http.throttle.ipv6Prefix must be an integer in 16..128, got ${shown(prefix)}`);
    }
    this.prefix = prefix as number;

    this.routeBase = `rate:${String(route.InternalType).toUpperCase()} ${path}`;
    this.route = `${this.routeBase}:${settings.limit}/${settings.windowSeconds}`;
    this.perRequest = typeof this.options.config === 'string' && this.Configuration.isBranched(this.options.config);
  }

  public async onBefore(ctx: IMiddlewareContext): Promise<Response | void> {
    const settings = this.effectiveSettings();
    if (settings === false) return;
    if (settings === undefined || this.route === '') {
      throw new InvalidOperation(`${this.constructor.name} was not registered on its route: a subclass overriding onRegister must call super.onRegister`);
    }

    const { res } = ctx;
    const { answer } = this.options;
    const headers = this.sendsHeaders(settings);

    // A closed route never opens, so a window reset or Retry-After would only invite a pointless retry.
    if (settings.limit === 0) {
      if (headers) {
        res.set('X-RateLimit-Limit', '0');
        res.set('X-RateLimit-Remaining', '0');
      }
      return answer ? answer(settings.windowSeconds) : tooManyRequests();
    }

    // A store failure rejects: the request fails closed through the error answer.
    const hit = await this.Store.increment(this.counterKey(ctx, settings), settings.windowSeconds);
    if (!answer) return headers ? rateLimitAnswer(res, settings.limit, hit) : quietRateLimitAnswer(settings.limit, hit);
    if (headers) setRateLimitHeaders(res, settings.limit, hit);
    if (hit.count <= settings.limit) return;

    const retryAfter = retryAfterSeconds(hit);
    if (headers) res.set('Retry-After', String(retryAfter));
    return answer(retryAfter);
  }

  /**
   * What the limit adds to the route's API document: its throttled answer (a custom `answer` only when marked with
   * `documentedAnswer`) and, when it sends them, the `X-RateLimit-*` headers and its effective numbers. Several
   * limits on one route document apart; a document generator decides which wins.
   */
  public override documentation(_route: IRoute): IRouteMiddlewareDoc | undefined {
    const settings = this.settings;
    if (!settings) return undefined;

    const headers = this.sendsHeaders(settings);
    const closed = settings.limit === 0;
    const responses = this.options.answer ? customAnswerDoc(this.options.answer, closed, headers) : { '429': tooManyRequestsDoc(closed, headers) };
    if (!headers) return responses ? { responses } : {};
    // A custom key counts on its own value first, so `by` would misstate what is counted.
    const counted = this.options.key ? {} : { by: settings.by };
    return {
      ...(responses ? { responses } : {}),
      // a closed route never lets a request through to a success answer
      ...(closed ? {} : { headers: rateLimitHeadersDoc() }),
      extensions: { 'x-rate-limit': [{ limit: settings.limit, windowSeconds: settings.windowSeconds, ...counted }] },
    };
  }

  private sendsHeaders(settings: RateLimitDefault): boolean {
    return settings.headers ?? this.options.headers ?? false;
  }

  private current(): Partial<IRateLimitSettings> {
    if (this.settings) return this.settings;
    return { ...this.options.default, ...defined({ limit: this.options.limit, windowSeconds: this.options.windowSeconds, by: this.options.by }) };
  }

  private resolveSettings(): RateLimitDefault | false {
    if (this.settings !== undefined) return this.settings;

    this.validate(OPTIONS_SCHEMA, this.options, '@RateLimit', InvalidArgument);
    const { config, limit, windowSeconds, by, default: fallback } = this.options;
    const inline = defined({ limit, windowSeconds, by });

    if (config === false) {
      const others = Object.keys(this.options).filter((k) => k !== 'config');
      if (others.length > 0) throw new InvalidArgument(`@RateLimit({ config: false }) declares no limit and takes no other option, got ${others.join(', ')}`);
      return (this.settings = false);
    }
    if (config === undefined) {
      return (this.settings = this.complete({ ...fallback, ...inline }, '@RateLimit', InvalidArgument));
    }

    if (Object.keys(inline).length > 0) {
      throw new InvalidArgument(`@RateLimit({ config: '${config}' }) takes its settings from config and default, not inline ${Object.keys(inline).join(', ')}`);
    }
    const base = this.complete(fallback, '@RateLimit.default', InvalidArgument);
    this.base = base;
    return (this.settings = this.fromConfigured(config, this.Configuration.get<unknown>(config), base));
  }

  private fromConfigured(config: string, configured: unknown, base: RateLimitDefault): RateLimitDefault | false {
    if (configured === false) return false;
    if (configured === undefined || configured === null) return base;

    this.validate(SETTINGS_SCHEMA, configured, config, InvalidOption);
    if (this.options.headers === false && (configured as IRateLimitSettings).headers !== undefined) {
      throw new InvalidOption(`${config} has unknown key headers: the route declares headers: false`);
    }
    return { ...base, ...defined(configured) };
  }

  private effectiveSettings(): RateLimitDefault | false | undefined {
    const config = this.options.config;
    return this.perRequest && typeof config === 'string' && this.base !== undefined ? this.requestSettings(config, this.base) : this.settings;
  }

  private requestSettings(config: string, base: RateLimitDefault): RateLimitDefault | false {
    const configured = this.Configuration.get<unknown>(config);
    if (typeof configured !== 'object' || configured === null) return this.fromConfigured(config, configured, base);
    let settings = this.perValue.get(configured);
    if (settings === undefined) {
      settings = this.fromConfigured(config, configured, base);
      this.perValue.set(configured, settings);
    }
    return settings;
  }

  private complete(settings: unknown, label: string, refusal: Refusal): RateLimitDefault {
    this.validate(COMPLETE_SETTINGS_SCHEMA, settings, label, refusal);
    return { by: 'ip', ...defined(settings as IRateLimitSettings) } as RateLimitDefault;
  }

  private validate(schema: object, value: unknown, label: string, refusal: Refusal): void {
    const [valid, errors] = this.Validator.tryValidate(schema, value as object);
    if (valid) return;
    const reasons = (errors ?? []).filter((e) => e.keyword !== 'anyOf' && e.keyword !== 'if').map((e) => describe(e, label));
    throw new refusal([...new Set(reasons)].join('; '));
  }

  private counterKey(ctx: IMiddlewareContext, settings: RateLimitDefault): string {
    const route = this.perRequest ? `${this.routeBase}:${settings.limit}/${settings.windowSeconds}` : this.route;
    // Only the tenant: a part an application registers for its idempotency keys may be chosen by the client, and
    // here it would buy that client one budget per value.
    const tenant = idempotencyScopeParts(this.ScopeParts, ctx.storage).find((part) => part.startsWith('tenant:'));
    const custom = this.options.key?.(ctx);
    const keyed = typeof custom === 'string' && custom !== '';
    if (!keyed && settings.by === 'tenant' && tenant !== undefined) return `${route}:${encodeURIComponent(tenant)}`;

    const scope = tenant === undefined || this.options.shared === true ? '' : `${encodeURIComponent(tenant)}:`;
    return `${route}:${scope}${keyed ? `key:${custom}` : this.subject(ctx, settings.by)}`;
  }

  private subject(ctx: IMiddlewareContext, by: RateLimitKey): string {
    const { req, storage } = ctx;

    if (by === 'principal') {
      const s = storage as unknown as { Principal?: IPrincipalLike | null; AuthnPrincipal?: IPrincipalLike | null } | undefined;
      const principal = s?.Principal ?? s?.AuthnPrincipal;
      if (principal?.authenticated === true && typeof principal.id === 'string') {
        // Escaped as @spinajs/principal's principalKey does, so the type/id split stays unambiguous.
        return `principal:${String(principal.type).replace(/%/g, '%25').replace(/:/g, '%3A')}:${principal.id}`;
      }
    }
    // Never req.ip: under express's own `trust proxy` it would come from a client-set X-Forwarded-For (SR-03).
    return `ip:${throttleIp(storage?.realIp ?? req.socket?.remoteAddress ?? 'unknown', this.prefix)}`;
  }
}

/**
 * Limits the route (or every route of the controller) to `limit` requests per `windowSeconds`, per client address or
 * per authenticated principal. Over the limit it answers 429 with `Retry-After`, the body `ThrottleMiddleware` sends.
 * The `X-RateLimit-*` headers are opt-in: with `headers: true`, every counted request gets them.
 *
 * The options form reads the numbers from configuration (`false` there takes the limit off the route), and can
 * replace the throttled answer, send the headers or count on a key of its own.
 *
 * ```ts
 * @Post()
 * @RateLimit(5, 300)
 * public resetPassword() { ... }
 *
 * @Post()
 * @RateLimit({ config: 'app.rateLimit.login', default: { limit: 30, windowSeconds: 60 }, answer: throttledLogin, headers: false })
 * public login() { ... }
 * ```
 */
export function RateLimit(limit: number, windowSeconds: number, by?: RateLimitKey): ReturnType<typeof Middleware>;
export function RateLimit(options: IRateLimitOptions): ReturnType<typeof Middleware>;
export function RateLimit(limitOrOptions: number | IRateLimitOptions, windowSeconds?: number, by: RateLimitKey = 'ip'): ReturnType<typeof Middleware> {
  return typeof limitOrOptions === 'number' ? Middleware(RateLimitMiddleware, limitOrOptions, windowSeconds, by) : Middleware(RateLimitMiddleware, limitOrOptions);
}
