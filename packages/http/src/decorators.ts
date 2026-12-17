import { Constructor, DI, getInheritedDescriptor, NewInstance } from '@spinajs/di';
import { HTTP_ERROR_MAP } from './tokens.js';
import { RouteType, IRouteParameter, ParameterType, IControllerDescriptor, MountCondition, BasePolicy, RouteMiddleware, IRoute, IOnErrorDescriptor, IUploadOptions, UuidVersion, IFormOptions, HttpAcceptHeaders, IMiddlewareContext } from './interfaces.js';
import { ArgHydrator } from './route-args/ArgHydrator.js';
import { ROUTE_ARG_SCHEMA } from './schemas/RouteArgsSchemas.js';
import type { Options as CsvParseOptions } from 'csv-parse';
import { filePathOfUrl, toArray } from '@spinajs/util';

import { RequestTypeRouteArgs } from './route-args/RequestFields.js';
import { ExpectedResponseUnacceptable, InvalidArgument } from '@spinajs/exceptions';
import type { ErrorClass, OnErrorHandler, OnErrorOptions } from './errors/on-error.js';
import { strictHeaderReader } from './headers.js';
import type { StrictHeaderOptions } from './headers.js';
import { resolveIdempotentOptions } from './idempotency/options.js';
import type { IdempotentOptions } from './idempotency/options.js';
import { IdempotencyMiddleware } from './idempotency/middleware.js';


export const CONTROLLED_DESCRIPTOR_SYMBOL = Symbol('CONTROLLER_SYMBOL');

function Controller(callback: (controller: IControllerDescriptor, target: any, propertyKey: symbol | string, indexOrDescriptor: number | PropertyDescriptor) => void) {
  return (target: any, propertyKey?: string | symbol, indexOrDescriptor?: number | PropertyDescriptor) => {
    const controller = target.prototype || target;

    // True only for the very first decorator that touches THIS class, since
    // getInheritedDescriptor stores own metadata as soon as it is called.
    const isFirstDecorator = !Reflect.getOwnMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, controller);

    // Own metadata per class. Reflect.getMetadata walks the prototype chain, so
    // a controller subclass used to find - and mutate - its parent's descriptor,
    // writing its routes into the package's controller. getInheritedDescriptor
    // hands back a copy pre-populated with everything inherited, so overriding
    // one route leaves the rest of the parent's routes intact.
    const metadata = getInheritedDescriptor<IControllerDescriptor>(controller, CONTROLLED_DESCRIPTOR_SYMBOL, createDefaultControllerDescriptor);

    if (isFirstDecorator) {
      // SourceFile is the one field that must NOT be inherited: a subclass is
      // declared in its own file and ControllersCache.getCache() parses that
      // file looking for the class BY NAME, so an inherited path would send it
      // to the package's file where the subclass does not exist. The collapse
      // otherwise keeps the ancestor's value, so stamp the class's own file
      // here - this is also the only frame from which the V8 stack still points
      // at the controller source rather than at the collapse machinery.
      metadata.SourceFile = captureControllerSourceFile();
      detachInheritedRoutes(metadata);
    }

    if (callback) {
      callback(metadata, target, propertyKey!, indexOrDescriptor!);
    }
  };
}

/**
 * Give this class its own copy of every route it inherited.
 *
 * The collapse rebuilds the Routes Map but copies its entries by reference, and
 * `Route()` hands whatever entry it finds under a member name straight to the
 * route decorators - all of which mutate it in place ( eg. `route.Path = path`,
 * `route.Policies.push(...)` ). Without this, a subclass overriding a single
 * route would rewrite the parent's path, policies and parameters: the same
 * cross-class corruption the own-descriptor change removes one level up, on the
 * most likely override shape of all ( eg. redeclare one route with a new path ).
 *
 * `Policies` is copied one level deep: the outer array holds one group array
 * per `@Policy()` call and `Policy()` pushes into the outer one, but a shared
 * inner group would still be reachable - copy both so neither can be reached
 * from the parent.
 *
 * Only the members that are mutated in place need copying. `Parameters` values
 * are patched field by field ( eg. `p.Type = type` in `Parameter()`, and
 * `rParam.Name` filled from the parsed source when the controller is
 * registered ), so the IRouteParameter objects are copied as well. `Options`
 * and `Schema` are only ever assigned wholesale, so sharing those references
 * with the parent is safe.
 */
function detachInheritedRoutes(descriptor: IControllerDescriptor) {
  for (const [member, route] of descriptor.Routes) {
    descriptor.Routes.set(member, {
      ...route,
      Policies: route.Policies.map((group) => [...group]),
      Middlewares: [...route.Middlewares],
      Parameters: new Map([...route.Parameters].map(([index, parameter]) => [index, { ...parameter }])),
    });
  }
}

function createDefaultControllerDescriptor(): IControllerDescriptor {
  return {
    BasePath: null,
    Middlewares: [],
    Policies: [],
    Routes: new Map<string, IRoute>(),
    // Stamped by Controller() right after the collapse, not here - see there
    // for why it must be the class's own file. ControllersCache needs it when
    // the controller was added through DI rather than the file scan.
    SourceFile: undefined,
  };
}

/**
 * Walk the current V8 stack and return the absolute path of the first frame
 * that is NOT inside this decorators module or a common transpiler helper.
 * That frame is the user's controller source file. Works equally for CJS
 * (path frames like `at ... (C:\\foo\\bar.js:12:3)`) and ESM (URL frames like
 * `at ... (file:///C:/foo/bar.js:12:3)`).
 */
export function captureControllerSourceFile(): string | undefined {
  const stack = new Error().stack;
  if (!stack) return undefined;

  const lines = stack.split('\n');
  const skipMarkers = [
    'decorators.ts',
    'decorators.js',
    // The descriptor collapse machinery in @spinajs/di sits between this module
    // and the controller source whenever it calls back into us, so its frames
    // must never be mistaken for the controller's file.
    'descriptor-inheritance',
    'tslib',
    'reflect-metadata',
    '__decorate',
    '__esDecorate',
    'node:internal',
  ];

  for (const line of lines) {
    if (skipMarkers.some(m => line.includes(m))) continue;
    // Match `(path:line:col)` or bare `path:line:col` at the end of the frame.
    const m = line.match(/\(([^()]+):\d+:\d+\)\s*$/) || line.match(/at\s+([^\s()]+):\d+:\d+\s*$/);
    if (!m) continue;

    let file = m[1];
    if (file.startsWith('file://')) {
      try {
        file = filePathOfUrl(file);
      } catch {
        // fall through with the raw match
      }
    }
    return file;
  }
  return undefined;
}

export function Route(callback: (controller: IControllerDescriptor, route: IRoute, target: any, propertyKey?: string | symbol, indexOrDescriptor?: number | PropertyDescriptor) => void) {
  return Controller((metadata: IControllerDescriptor, target: any, propertyKey: string | symbol, indexOrDescriptor: number | PropertyDescriptor) => {
    let route: IRoute | null = null;
    if (propertyKey) {
      if (metadata.Routes.has(propertyKey)) {
        route = metadata.Routes.get(propertyKey)!;
      } else {
        route = {
          InternalType: RouteType.UNKNOWN,
          Method: propertyKey,
          Middlewares: [],
          Parameters: new Map<number, IRouteParameter>(),
          Path: '',
          Policies: [],
          Type: RouteType.UNKNOWN,
          Options: null,
          Schema: null,
        };
      }

      metadata.Routes.set(propertyKey, route);
    }

    if (callback) {
      callback(metadata, route!, target, propertyKey, indexOrDescriptor);
    }
  });
}

/**
 * Handles errors of the route chain ( policies, route middlewares, argument extraction, the action, onAfter ) by type and stage.
 *
 * On a class: every route of the controller. On a method: that route, ahead of the controller's handlers. Stackable;
 * stacked handlers run in declaration order. The handler returns an Error ( replaces the error ), a Response ( answers
 * and swallows the error ) or nothing ( the error continues unchanged ).
 */
export function OnError<E extends Error>(on: (abstract new (...args: any[]) => E) | readonly ErrorClass[], handler: OnErrorHandler<E>, options: OnErrorOptions = {}) {
  const descriptor: IOnErrorDescriptor = {
    On: Array.isArray(on) ? (on as readonly ErrorClass[]) : [on as ErrorClass],
    Handler: handler as OnErrorHandler,
    Stages: options.stages,
  };

  return Route((controller: IControllerDescriptor, route: IRoute | null) => {
    const target = route ?? controller;
    // Decorators run bottom-up; prepending keeps the declaration order of stacked @OnError.
    target.ErrorHandlers = [descriptor, ...(target.ErrorHandlers ?? [])];
  });
}

/**
 * Ugly hack to specify type for route args. Mostly used to define type of array, becouse typescript does not
 * have information about this.
 */
export function Type(type: any) {
  return Route((_: IControllerDescriptor, route: IRoute, _target: any, _propertyKey?: string | symbol, index?: number | PropertyDescriptor) => {

    if(typeof index !== 'number'){
      throw new Error(`@Type decorator can be used only on method parameters. Invalid usage on ${String(_propertyKey)} of ${_target.constructor.name}`);
    }

    if (route.Parameters.has(index)) {
      route.Parameters.get(index)!.RuntimeType = type;
    } else {
      const param: IRouteParameter = {
        Index: index,
        Name: '',
        RuntimeType: type,
        RouteParamSchema: '',
        Options: null,
        Type: '' as any,
      };

      route.Parameters.set(index, param);
    }
  });
}

/** The framework's default schema of a scalar route argument, `null` for any other runtime type. */
export function routeParamSchemaFor(runtimeType: unknown): object | null {
  switch ((runtimeType as { name?: unknown } | undefined)?.name) {
    case 'Number':
      return ROUTE_ARG_SCHEMA.Number;
    case 'String':
      return ROUTE_ARG_SCHEMA.String;
    case 'Boolean':
      return ROUTE_ARG_SCHEMA.Boolean;
    default:
      return null;
  }
}

export function Parameter(type: ParameterType | string, schema?: any, options?: any) {
  return (_: IControllerDescriptor, route: IRoute, target: any, propertyKey?: string | symbol, index?: number | PropertyDescriptor) => {

    if(propertyKey === undefined){
      throw new Error(`propertyKey is required for @Parameter decorator. Invalid usage on ${target.constructor.name}`);
    }

    if(typeof index !== 'number'){
      throw new Error(`@Parameter decorator can be used only on method parameters. Invalid usage on ${propertyKey.toString()} of ${target.constructor.name}`);
    }

    // Absent in a build without decorator metadata: the manifest supplies the type before the routes are built.
    const paramTypes = Reflect.getMetadata('design:paramtypes', target.prototype || target, propertyKey) as unknown[] | undefined;
    const rType = paramTypes?.[index];
    const tSchema = routeParamSchemaFor(rType);

    if (route.Parameters.has(index)) {
      const p = route.Parameters.get(index);

      if(!p){
        throw new Error(`Failed to get parameter metadata for parameter at index ${index} of method ${String(propertyKey)} in controller ${target.constructor.name}`);
      }
      
      p.Type = type;
      p.Options = options;
      p.RouteParamSchema = tSchema;
      p.Schema = schema;
    } else {
      const param: IRouteParameter = {
        Index: index,
        Name: '',
        RuntimeType: rType,
        RouteParamSchema: tSchema,
        Schema: schema,
        Options: options,
        Type: type,
      };

      route.Parameters.set(index, param);
    }
  };
}

/**
 * Tells controller how to fill up incoming parameters in controller actions
 *
 * @param hydrator - hydrator class that will fill up incoming argument
 * @param options - additional options passed to hydrator
 */
export function Hydrator(hydrator: Constructor<ArgHydrator>, ...options: any[]) {
  return (target: any) => {
    if (!Reflect.getOwnMetadata('custom:arg_hydrator', target)) {
      Reflect.defineMetadata(
        'custom:arg_hydrator',
        {
          hydrator,
          options,
        },
        target,
      );
    }
  };
}

export function HandleException(exception: Constructor<Error> | Constructor<Error>[]) {
  return (target: any) => {
    toArray(exception).forEach((e) => {
      DI.register(target).asMapValue(HTTP_ERROR_MAP.key, e.name);
    });
  };
}

/**
 * Attach a policy - or a set of policies that must ALL hold - to a controller
 * or a single route.
 *
 * Every `@Policy()` call forms one group. Policies inside a group are combined
 * with AND, groups with each other are combined with OR:
 *
 * ```ts
 * \@Policy(A)
 * \@Policy([B, C])   // pass = A OR ( B AND C )
 * ```
 *
 * Pass an array whenever a route needs several conditions at once ( eg. an
 * authorized session AND a feature switch ). Stacking separate `@Policy()`
 * decorators keeps the older OR meaning, which is what lets one resource have
 * several independent access paths ( eg. api token OR session ).
 *
 * @param policy - policy, or array of policies to combine with AND. Each entry is a type or a path in configuration to the policy to inject ( eg. metrics.auth.policy )
 * @param options - options passed to every policy in this group when it is resolved
 */
export function Policy(policy: Constructor<BasePolicy> | string | (Constructor<BasePolicy> | string)[], ...options: any[]) {
  return Route((controller: IControllerDescriptor, route: IRoute, _: any, _1?: string | symbol, _2?: number | PropertyDescriptor) => {
    // toArray() checks Array.isArray, so a configuration key stays one policy
    // instead of being spread into its characters.
    const group = toArray<Constructor<BasePolicy> | string>(policy).map((p) => ({
      Options: options,
      Type: p,
    }));

    if (group.length === 0) {
      return;
    }

    if (route) {
      route.Policies.push(group);
    } else {
      controller.Policies.push(group);
    }
  });
}

/**
 * Declares that the route, or on a class every route of the controller, is open to everyone on purpose, and why.
 * Metadata only: it grants nothing and checks nothing at request time. `spinajs doctor` reads it, so a deliberately
 * public route (login, health check, webhook) is not reported as a route with no policy. Combining it with `@Access`
 * or `@Policy` on the same route or its class is contradictory, and doctor warns about it.
 */
export function Public(reason: string) {
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw new InvalidArgument('@Public needs a reason');
  }
  return Route((controller: IControllerDescriptor, route: IRoute) => {
    (route ?? controller).Public = reason;
  });
}

/**
 * Runs the route at most once per `Idempotency-Key` header, principal and route while its reply is kept: a repeat gets
 * the stored JSON reply with `Idempotent-Replayed: true`. Needs `@spinajs/idempotency` installed. Options are checked
 * here, so a wrong one fails at import. See docs/http/26-idempotency.md.
 */
export function Idempotent(options?: IdempotentOptions): MethodDecorator {
  const resolved = resolveIdempotentOptions(options);
  return Route((_: IControllerDescriptor, route: IRoute | null) => {
    if (!route) {
      throw new InvalidArgument('@Idempotent goes on a route method, not on a controller');
    }
    route.Idempotency = resolved;
    // a second @Idempotent (or a subclass re-decorating an inherited route) must not nest another gate
    const entry = { Type: IdempotencyMiddleware, Options: [resolved] };
    const i = route.Middlewares.findIndex((m) => m.Type === IdempotencyMiddleware);
    if (i >= 0) {
      route.Middlewares[i] = entry;
    } else {
      route.Middlewares.push(entry);
    }
  }) as MethodDecorator;
}

export function Middleware(policy: Constructor<RouteMiddleware>, ...options: any[]) {
  return Route((controller: IControllerDescriptor, route: IRoute, _: any, _1?: string | symbol, _2?: number | PropertyDescriptor) => {
    const pDesc = {
      Options: options,
      Type: policy,
    };

    if (route) {
      route.Middlewares.push(pDesc);
    } else {
      controller.Middlewares.push(pDesc);
    }
  });
}

/** Refuses a request whose `Accept` header allows none of the given types; mounted by {@link Accepts}. */
@NewInstance()
export class AcceptsMiddleware extends RouteMiddleware {
  constructor(public readonly accepts: HttpAcceptHeaders) {
    super();
  }

  public async onBefore({ req, res, route }: IMiddlewareContext): Promise<void> {
    const paramExtract = await DI.resolve(RequestTypeRouteArgs);
    const { Args } = await paramExtract.extract(null as any, null as any, null as any, req, res, route!);

    if (!(Args & this.accepts)) {
      throw new ExpectedResponseUnacceptable(`Accepted content type ${this.accepts} is not supported`);
    }
  }
}

/**
 * Answers 406 Not Acceptable when the request's `Accept` header allows none of `accepts`.
 */
export function Accepts(accepts: HttpAcceptHeaders) {
  return Middleware(AcceptsMiddleware, accepts);
}

/**
 * Mounts the controller only when `condition` returns `true`. `Controllers` calls it once per boot, with the container and
 * the configuration: for each listed controller while it builds the list, before it creates any controller; for a type
 * passed to `add()` when `add()` runs. A controller that does not mount has no routes, is missing from
 * `Controllers.Controllers` and from an OpenAPI document built from it (a document built from the manifest still lists
 * its routes), and is not created by `Controllers`: it exists only when something else registers it as `BaseController`
 * or resolves the class itself.
 *
 * ```ts
 * \@MountWhen((_, config) => config.get<boolean>('app.reports.enabled', false))
 * export class ReportsController extends BaseController {}
 * ```
 *
 * A subclass inherits the condition; its own `@MountWhen` replaces it.
 */
export function MountWhen(condition: MountCondition) {
  return Controller((metadata: IControllerDescriptor) => {
    metadata.MountWhen = condition;
  });
}

/**
 * Sets the URL segment of every route of the controller. The object form reads `config` from the
 * configuration when the routes are built and falls back to `default` while the key is unset.
 */
export function BasePath(path: string | { readonly config: string; readonly default: string }) {
  return Controller((metadata: IControllerDescriptor) => {
    if (typeof path === 'string') {
      metadata.BasePath = path;
      metadata.BasePathConfig = null;
    } else {
      metadata.BasePath = path.default;
      metadata.BasePathConfig = path.config;
    }
  });
}

const CSRF_EXEMPT_SYMBOL = Symbol.for('spinajs:http:csrf-exempt');

/**
 * Takes the route, or on a class every route of the controller, out of the CsrfGuard check. For server-to-server
 * callbacks (webhooks, OIDC back-channel logout) that never act on the browser's ambient credentials.
 */
export function CsrfExempt() {
  return (target: object, propertyKey?: string | symbol, _descriptor?: PropertyDescriptor) => {
    if (propertyKey === undefined) {
      Reflect.defineMetadata(CSRF_EXEMPT_SYMBOL, true, (target as { prototype: object }).prototype);
    } else {
      Reflect.defineMetadata(CSRF_EXEMPT_SYMBOL, true, target, propertyKey);
    }
  };
}

/** Whether `@CsrfExempt()` marks the route `member` of `controller`, or the whole controller class (inherited too). */
export function isCsrfExempt(controller: object, member: string | symbol): boolean {
  return Reflect.getMetadata(CSRF_EXEMPT_SYMBOL, controller, member) === true || Reflect.getMetadata(CSRF_EXEMPT_SYMBOL, controller) === true;
}

export function FromDI() {
  return Route(Parameter(ParameterType.FromDi));
}

/**
 * Gets whole body field
 * @returns body field of request
 */
export function BodyField() {
  return Route(Parameter(ParameterType.BodyField));
}

export function AcceptType() {
  return Route(Parameter(ParameterType.RequestType));
}

/**
 * Gets all headers field ot type express.IncommingHttpHeaders
 * @returns headers field of request
 */
export function HeadersField() {
  return Route(Parameter(ParameterType.Headers));
}

/**
 * Get whole query field from request.
 *
 * @returns whole request field of request
 */
export function QueryField() {
  return Route(Parameter(ParameterType.QueryField));
}

/**
 * Get whole params field from request.
 * @returns whole request field of request
 */
export function ParamField() {
  return Route(Parameter(ParameterType.ParamField));
}

/**
 * Route parameter taken from query string eg. route?id=1
 *
 * @param schema - parameter json schema for optional validation
 */
export function Query(schema?: any, options?: { required?: boolean }) {
  return Route(Parameter(ParameterType.FromQuery, schema, options));
}

/**
 * Route parameter taken from message body (POST)
 *
 * @param options - `required`: an absent body fails validation; `sensitive`: body fields (a password) that leave
 *   `req.body`, with `req.rawBody`, once the argument holds them
 */
export function Body(options?: { required?: boolean; sensitive?: readonly string[] }) {
  return Route(Parameter(ParameterType.FromBody, null, options));
}

/**
 * Route parameter taken from url parameters eg. route/:id
 *
 * @param schema - parameter json schema for optional validation
 */
export function Param(schema?: any, options?: { required?: boolean }) {
  return Route(Parameter(ParameterType.FromParams, schema, options));
}

/**
 * Options of {@link Header}. `once`, `maxLength` and `pattern` read the header with {@link strictHeader}: a header the
 * client sent but that fails them answers 400 (`ValidationFailed`); an absent one stays undefined.
 */
export interface IHeaderArgOptions {
  /** An absent (or empty) header fails validation. */
  required?: boolean;
  /** Refuse a header sent on more than one line, which Node joins with `, ` or cuts to its first copy. */
  once?: boolean;
  /** The longest value accepted. Implies `once`. */
  maxLength?: number;
  /** Must match the whole value: anchored with `^` and `$`, no `g`, `y` or `m` flag. Implies `once`. */
  pattern?: RegExp;
}

/** The strictHeader options of a `@Header()`, checked here so a bad one throws when the controller loads. */
function strictHeaderOptionsOf(options: IHeaderArgOptions | undefined): StrictHeaderOptions | undefined {
  const { once, maxLength, pattern } = options ?? {};
  if (maxLength === undefined && pattern === undefined) return once === true ? { maxLength: Number.MAX_SAFE_INTEGER } : undefined;
  if (once === false) throw new TypeError('@Header() maxLength and pattern refuse a repeated header too; drop once: false');

  const strict: StrictHeaderOptions = { maxLength: maxLength ?? Number.MAX_SAFE_INTEGER, ...(pattern === undefined ? {} : { pattern }) };
  strictHeaderReader('', strict);
  return strict;
}

/**
 * Gets parameter from request header. If not keyname is provided
 * variable name is used as header key name
 *
 * Without `once`, `maxLength` or `pattern` the value is Node's folded one: a repeat joined with `, `, or only the first
 * copy of `Authorization`, `Host` and a few others. The next major makes `once` the default.
 *
 * @param keyName - header key name ( optional )
 * @param schema - schema for validation ( optional )
 * @param options - see {@link IHeaderArgOptions}; `maxLength` or `pattern` with a bad value throws `TypeError` here
 */
export function Header(keyName?: string, schema?: any, options?: IHeaderArgOptions) {
  const strict = strictHeaderOptionsOf(options);
  return Route(Parameter(ParameterType.FromHeader, schema, { key: keyName, ...options, ...(strict === undefined ? {} : { strict }) }));
}

/**
 *
 * Parameter as file
 *
 * @param options - upload options
 */
export function File(options?: IUploadOptions) {
  return Route(Parameter(ParameterType.FromFile, null, options));
}

/**
 * Multiple uploaded files for a form field, always returned as an array
 * (even when a single file is sent). Semantic alias over {@link File}.
 *
 * @param options - upload options
 */
export function Files(options?: IUploadOptions) {
  return Route(Parameter(ParameterType.FromFile, null, { ...(options ?? {}), asArray: true }));
}

/**
 * Client IP address (as resolved by the RealIp middleware).
 */
export function Ip() {
  return Route(Parameter(ParameterType.Ip, null));
}

/**
 * Per-request correlation id (matches the `x-request-id` response header).
 */
export function RequestId() {
  return Route(Parameter(ParameterType.RequestId, null));
}

/**
 * `User-Agent` request header.
 */
export function UserAgent() {
  return Route(Parameter(ParameterType.UserAgent, null));
}

/**
 * `Referer` (or `Referrer`) request header.
 */
export function Referer() {
  return Route(Parameter(ParameterType.Referer, null));
}

/**
 * Raw request body Buffer, for webhook signature verification. Captured for
 * JSON requests via the express.json `verify` hook.
 */
export function RawBody() {
  return Route(Parameter(ParameterType.RawBody, null));
}

/**
 * Parses an XML request body into an object.
 *
 * @param options - fast-xml-parser options (optional)
 */
export function FromXml(options?: any) {
  return Route(Parameter(ParameterType.FromXml, null, options));
}

/**
 * Data taken from cvs file that is uploaded. Actions receives parsed data
 *
 * @param options - upload options
 * @param cvsParseOptions - cvs parser options
 * @param schema - optional schema for data validation
 */
export function CsvFile(cvsParseOptions?: CsvParseOptions) {
  return Route(Parameter(ParameterType.FromCSV, null, cvsParseOptions));
}

/**
 * Data taken from cvs file that is uploaded. Actions receives parsed data
 *
 * @param options - upload options
 * @param schema - optional schema for data validation
 */
export function JsonFile(options?: IUploadOptions) {
  return Route(Parameter(ParameterType.FromJSONFile, null, options));
}

/**
 *
 * Parameter taken from form data (multipart-form)
 *
 * @param options - upload options
 */
export function Form(options?: IFormOptions) {
  return Route(Parameter(ParameterType.FromForm, null, options));
}

/**
 *
 * Parameter taken from form data (multipart-form)
 *
 * @param options - upload options
 */
export function FormField(schema?: any, options?: IFormOptions) {
  return Route(Parameter(ParameterType.FormField, schema, options));
}

/**
 *
 * Shortcut for parameter as autoincrement primary key ( number greater than 0)
 *
 */
export function PKey(type?: ParameterType) {
  return Route(Parameter(type ? type : ParameterType.FromParams, { type: 'number', minimum: 0 }));
}

/**
 *
 * Shortcut for parameter as uuid primary key ( string with 32 length )
 *
 */
export function Uuid(type?: ParameterType, version?: UuidVersion) {
  return Route(
    Parameter(
      type ? type : ParameterType.FromParams,
      { type: 'string', minLength: 36, maxLength: 36, pattern: '^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$' },
      {
        version: version ?? UuidVersion.v4,
      },
    ),
  );
}

/**
 *
 *  Express request
 *
 */
export function Req() {
  return Route(Parameter(ParameterType.Req, null));
}

/**
 *
 *  Express res
 *
 */
export function Res() {
  return Route(Parameter(ParameterType.Res, null));
}

/**
 * Records a `ParameterType.FromModel` parameter.
 *
 * @deprecated no package registers a `FromModel` handler, so the route answers 500.
 * Use `@FromModel()` or `@AsModel()` from `@spinajs/orm-http`.
 * @param model - model class
 */
export function Model(model: Constructor<any>) {
  return Route(Parameter(ParameterType.FromModel, null, { type: model }));
}

/**
 *
 * Parameter taken from coockie
 *
 * @param options - upload options
 */
export function Cookie(secure = false) {
  return Route(Parameter(ParameterType.FromCookie, { type: 'string' }, { secure }));
}

/**
 * Creates HEAD http request method
 * @param path - url path to method eg. /foo/bar/:id
 */
export function Head(path?: string, schema?: any) {
  return Route((_, route: IRoute) => {
    route.Type = RouteType.HEAD;
    route.InternalType = RouteType.HEAD;
    route.Path = path;
    route.Schema = schema;
  });
}

/**
 * Creates PATCH http request method
 * @param path - url path to method eg. /foo/bar/:id
 */
export function Patch(path?: string, schema?: any) {
  return Route((_, route: IRoute) => {
    route.Type = RouteType.PATCH;
    route.InternalType = RouteType.PATCH;
    route.Path = path;
    route.Schema = schema;
  });
}

/**
 * Creates DELETE http request method
 * @param path - url path to method eg. /foo/bar/:id
 * @param routeName - route name visible in api. If undefined, method name is taken
 */
export function Del(path?: string, schema?: any) {
  return Route((_, route: IRoute) => {
    route.Type = RouteType.DELETE;
    route.InternalType = RouteType.DELETE;
    route.Path = path;
    route.Schema = schema;
  });
}

/**
 * Creates PUT http request method
 * @param path - url path to method eg. /foo/bar/:id
 */
export function Put(path?: string, schema?: any) {
  return Route((_, route: IRoute) => {
    route.Type = RouteType.PUT;
    route.InternalType = RouteType.PUT;
    route.Path = path;
    route.Schema = schema;
  });
}

/**
 * Creates GET http request method
 * @param path - url path to method eg. /foo/bar/:id
 */
export function Get(path?: string, schema?: any) {
  return Route((_, route: IRoute) => {
    route.Type = RouteType.GET;
    route.InternalType = RouteType.GET;
    route.Path = path;
    route.Schema = schema;
  });
}

/**
 * Creates POST http request method
 *
 * @param path - url path to method eg. /foo/bar
 */
export function Post(path?: string, schema?: any) {
  return Route((_, route: IRoute) => {
    route.Type = RouteType.POST;
    route.InternalType = RouteType.POST;
    route.Path = path;
    route.Schema = schema;
  });
}
