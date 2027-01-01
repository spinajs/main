export const MANIFEST_VERSION = 2 as const;

export interface SourceRef { file: string; line: number; col: number; package: string }

export type Condition =
  | { kind: 'config'; path: string }       // registered only when config at `path` is truthy
  | { kind: 'dynamic'; reason: string };                    // analyzer could not decide; doctor reports it

export type Lifetime = 'singleton' | 'new-instance' | 'per-child' | 'per-instance-check';

export interface ServiceEntry {
  id: string;                       // `${package}:${className}`
  className: string;
  registeredAs: string[];           // DI keys (class names or string tokens) this class is bound to; includes itself when asSelf
  lifetime: Lifetime;
  async: boolean;                   // extends AsyncService
  bootstrapper: boolean;            // extends Bootstrapper
  ctorInjects: string[];            // DI keys from @Inject, positional
  /** Parallel to `ctorInjects`: the token is a non-abstract class, which the container constructs even without a registration. Omitted when no entry is true. */
  ctorConcrete?: boolean[];
  /** `concrete`: the injected type is a non-abstract class; `check`: injected with `{ check: true }`, which throws when unregistered. */
  propertyInjects: PropertyInject[];
  /** Imperative DI.resolve(X) calls inside methods; `awaited:false` on an async provider is doctor DI003. */
  imperativeResolves?: { token: string; method: string; awaited: boolean; source: SourceRef }[];
  condition?: Condition;
  source: SourceRef;
}

/** `tokenRef`: the declared property type, recorded when the decorator names no type. */
export interface PropertyInject { property: string; token: string; optional: boolean; array: boolean; lazy?: boolean; concrete?: boolean; check?: boolean; tokenRef?: RuntimeTypeRef }

/** What `design:type` would hold for the injected properties of one class. Only a package built without decorator metadata has these. */
export interface ClassPropertiesEntry { id: string; className: string; properties: PropertyInject[]; source: SourceRef }

export interface ValueEntry { token: string; kind: 'value' | 'map'; mapKey?: string; value?: unknown /* literal when known; __http_error_map__: { response: string; status?: number } */; source: SourceRef; condition?: Condition }

export interface TypeRef {
  /** Canonical display name, e.g. 'Promise<Ok<UserDto[]>>' unwrapped to the payload */
  text: string;
  /** `$id` of the derived schema in `schemas`, when derivation succeeded (C1); absent in B-only builds */
  schema?: string;
  /** The runtime value `emitDecoratorMetadata` would record for the type; set on route arguments, socket payloads and property injections only. */
  ref?: RuntimeTypeRef;
  /** Why a class has no `ref`, for the error of a build without decorator metadata: not exported, or in a package without a manifest fragment. */
  refProblem?: string;
}

/**
 * Where a runtime type lives. `package: 'global'` (with `file: ''`) names a global constructor such as `Number` or `Date`;
 * otherwise `file` is package-relative, `src/x.ts` in the package's own source or the built `lib/x.js` of a dependency.
 */
export interface RuntimeTypeRef { package: string; file: string; export: string }

/**
 * `ParamEntry.kind` of a parameter under a decorator the compiler does not know (`@Filter`, `@CurrentUser`, an app's own
 * `Parameter()`): its runtime type is recorded, how it binds is not, so it never counts as a wire argument (`wire.in: 'none'`).
 */
export const DECORATED_PARAM_KIND = 'Decorated';

/** `none`: injected by the framework or set by the user agent (`FromDi`, `Req`, `Ip`, `UserAgent`, ...), not part of a call. */
export type WireLocation = 'query' | 'path' | 'body' | 'header' | 'cookie' | 'multipart' | 'none';

/**
 * - `value`: one plain string under `name` (a primitive, literal union or enum; a file part; a hydrated type such as luxon `DateTime`).
 * - `json`: `JSON.stringify(value)` under `name` (a class, object, array, `any` or mixed union read from a query key, url segment, header or cookie).
 * - `whole`: the argument is the container itself: the whole query (flat, string values), params, headers, form, or body.
 * - `field`: `body[name]` (one of several `@Body` arguments, or a primitive single `@Body`).
 */
export type WireShape = 'value' | 'json' | 'whole' | 'field';

/** How a client sends a route argument, as the `@spinajs/http` route-arg that reads it binds it. */
export interface ParamWire {
  in: WireLocation;
  /** Key on the wire; absent for `whole`. A header name is lower-cased. */
  name?: string;
  shape: WireShape;
  /** Repeated parts or fields under `name` (`@Files`, an array `@FormField`). */
  multiple?: true;
}

export interface ParamEntry {
  index: number;
  name: string;                      // from the AST, replaces cache.ts
  kind: string;                      // the ParameterType the runtime registers it under: 'FromBody', 'FromQuery', 'FromDi', 'ArgAsRequest', orm-http 'AsDbModel', …
  runtimeType: TypeRef;
  required: boolean;
  options?: unknown;                 // decorator options object when it is a literal
  schema?: string;                   // explicit @Body/@Query schema `$id` (inline schemas are hoisted into `schemas`)
  /** Absent in fragments older than the field. */
  wire?: ParamWire;
}

export interface PolicyRef { type: string; options?: unknown[] }

/**
 * A route middleware of a controller or route, in source order: the runtime applies decorators bottom-up, so it mounts them
 * in the reverse order of one class's or one method's list. `options`: the literal arguments after the type of
 * `@Middleware(Type, ...options)`, the constructor options. `decoratorArgs`: the literal arguments of a decorator that mounts
 * the middleware itself (`@Accepts`, `@BotCheck`, ...), which need not be the constructor options. Either is omitted when an
 * argument is not a plain JSON literal in the source.
 */
export interface MiddlewareRef { type: string; options?: unknown[]; decoratorArgs?: unknown[] }

/**
 * An `http.routes.middlewares` entry by its type name; `fromClass` when the entry is the class itself, which needs no
 * registration; `withOptions` when it passes constructor options, whose values are never recorded.
 */
export interface GlobalMiddlewareRef { type: string; fromClass?: true; withOptions?: true }

/**
 * `arg` is the `ParamEntry.name` of the route argument, the code name, not the wire key: read how the value travels from
 * that entry's `wire`. `path` is the property inside an object argument, `[]` for the argument itself.
 */
export interface PaginationParam { arg: string; path: string[] }

/** On a route whose reply is the `@spinajs/http` `Page<T>` (`offset`) or `CursorPage<T>` (`cursor`). */
export interface RoutePagination {
  kind: 'offset' | 'cursor';
  /** Schema of one item, so the client can type `items` without unwrapping the page schema. */
  item: TypeRef;
  /** Where the page parameter travels: `page` for `offset`, `cursor` or `after` for `cursor`. Absent when the route has none (doctor HTTP007). */
  param?: PaginationParam;
  /** Where the page size travels: `pageSize`, `perPage` or `limit`. */
  size?: PaginationParam;
  /** First page index for `offset`, from the parameter schema's `minimum` (0 or 1); default 1. */
  firstPage?: number;
}

export interface RouteEntry {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'file';
  path: string;
  handler: string;                   // method name
  /**
   * The request path the route answers at, `servedPath(routeFullPath(mountPath, path, handler))`, without the global
   * `http.controllers.route.prefix`: with one, it is `servedPath(withRoutePrefix(prefix, fullPath))`. A `basePathConfig`
   * controller uses its default.
   */
  fullPath: string;
  params: ParamEntry[];
  returnType: TypeRef;
  /** Absent on a route that does not return a page. */
  pagination?: RoutePagination;
  policies: PolicyRef[][];           // groups: OR between groups, AND inside
  middlewares: MiddlewareRef[];
  access?: string[];                 // @Access permissions (authz-http)
  allowAnonymous?: boolean;
  public?: string;                   // @Public reason (http)
  idempotency?: { required: boolean }; // @Idempotent (http)
  doc?: { summary?: string; description?: string; tags?: string[]; deprecated?: boolean; responses?: { status: number; description?: string; type?: TypeRef }[] };
  /** Id of the controller entry that declared the route, when the controller inherits it. */
  inheritedFrom?: string;
  source: SourceRef;
}

/**
 * On an app's class outside the `system.dirs` of its section. The entry keeps the class's metadata, but the manifest never
 * loads the class: it runs only if something registers it (an import, `DI.register`, a source, `Controllers.add`), as in discovery.
 */
export type MountedBy = 'di';

/**
 * On a schedule, socket controller or migration its module does not export. These register as the module is evaluated, so
 * the import is enough; any other class missing from its module means the manifest is stale.
 */
export type NotExported = false;

export type ManifestSection = 'controllers' | 'socketControllers' | 'schedules' | 'commands' | 'migrations';

/**
 * A file a directory scan of the section imports and no loaded entry of it brings in. The manifest imports it as well: the
 * scan runs its decorators and registrations.
 */
export interface ScanFile {
  section: ManifestSection;
  source: SourceRef;
}

export interface ControllerEntry {
  id: string; className: string;
  basePath: string | null; basePathConfig?: string;   // as declared; null without @BasePath
  /** Effective base the routes are mounted under (`controllerMountPath`); absent in fragments older than the field. */
  mountPath?: string;
  policies: PolicyRef[][]; middlewares: MiddlewareRef[];
  access?: string[]; allowAnonymous?: boolean;   // class-level @Access / @AllowAnonymous
  public?: string;                   // class-level @Public reason
  routes: RouteEntry[];
  /** Ids of the ancestor entries whose routes and guards are merged into this one, nearest first. */
  bases?: string[];
  condition?: Condition;
  mountedBy?: MountedBy;
  source: SourceRef;
}

export interface SocketCommandEntry { name: string; handler: string; payload: TypeRef; result: TypeRef; /** The handler returns an async iterable; `result` describes one item */ stream?: true; options: { idempotent?: boolean; ordered?: 'connection' | 'client'; timeoutMs?: number }; access?: string[]; /** `@SocketAccess(…, { fields })`: the result is redacted per the decision's field set ( 'filter-rows': per row ) */ fields?: 'filter' | 'filter-rows'; policies: PolicyRef[][]; /** `$id` in `schemas` of the `@Payload(schema)` schema, which the runtime validates instead of the derived one; omitted without one */ payloadSchema?: string; /** `@UseSocketMiddleware` on the handler, in source order; omitted when empty */ middlewares?: MiddlewareRef[]; /** Index of the `@Payload` argument, which a subclass re-types through generics */ payloadIndex?: number; inheritedFrom?: string; source: SourceRef }
/** `handler`: the method that handles the event; absent in fragments older than the field. */
export interface SocketEventEntry { name: string; handler?: string; payload: TypeRef; payloadIndex?: number; /** As on a command. */ payloadSchema?: string; access?: string[]; /** Omitted when empty. */ policies?: PolicyRef[][]; inheritedFrom?: string }
export interface SocketControllerEntry { id: string; className: string; prefix: string; /** `id` of the `socketContracts` entry named by `@SocketController(prefix, { contract })` */ contract?: string; /** Class-level `@SocketAccess` / `@SocketPolicy`, ANDed with each handler's own; omitted when empty. */ access?: string[]; /** Class-level `@SocketAccess(…, { fields })`: applies to each command without its own `@SocketAccess`; absent in fragments older than the field, which then type such commands too wide until rebuilt. */ fields?: 'filter' | 'filter-rows'; policies?: PolicyRef[][]; /** `@UseSocketMiddleware` on the class, mounted on every command; a base's come first; omitted when empty */ middlewares?: MiddlewareRef[]; commands: SocketCommandEntry[]; events: SocketEventEntry[]; /** The declared type of every `@FromDI()` parameter, hooks included; omitted when there is none. */ diArgs?: { handler: string; index: number; ref?: RuntimeTypeRef; refProblem?: string }[]; /** Ids of the ancestor entries whose handlers are merged into this one, nearest first. */ bases?: string[]; mountedBy?: MountedBy; exported?: NotExported; source: SourceRef }
export interface SocketContractCommand { payload: TypeRef; result: TypeRef }
export interface SocketContractEntry { id: string; /** Name the `defineContract` variable is exported under; lets a dependent package resolve a contract it imports */ exportName?: string; commands: Record<string, SocketContractCommand>; events: Record<string, TypeRef>; clientEvents: Record<string, TypeRef>; source: SourceRef }

export interface ConfigModuleEntry { module: string; schemaId: string; defaultsFile?: string; source: SourceRef }
export interface ConfigUsageEntry { path: string; source: SourceRef }   // every @Config('x.y') / config.get('x.y') literal

/** D8 type families. `migrate-diff` compares an inferred column by family only. `enum` is never inferred; only `@Column({ family: 'enum' })` produces it. */
export type ColumnFamily = 'integer' | 'bigint' | 'decimal' | 'float' | 'text' | 'boolean' | 'date' | 'datetime' | 'time' | 'json' | 'binary' | 'uuid' | 'enum';

/**
 * `default`: a literal, or `{ raw }` SQL such as `CURRENT_TIMESTAMP`. `inferred`: the family was not stated (no `@Column`,
 * or one without `family`) and comes from the TypeScript type; the other members are always what the decorator states.
 */
export interface ColumnSqlSpec {
  family: ColumnFamily;
  nativeType?: string;
  length?: number;
  precision?: number;
  scale?: number;
  unsigned?: boolean;
  default?: string | number | boolean | null | { raw: string };
  autoIncrement?: boolean;
  unique?: boolean;
  enumValues?: string[];
  version?: boolean;
  inferred?: boolean;
}

/** `nullsNotDistinct`: a unique index that treats NULLs as equal (PostgreSQL 15+ `NULLS NOT DISTINCT`); absent in fragments older than the field. */
export interface ModelIndex { name?: string; columns: string[]; unique: boolean; nullsNotDistinct?: boolean }

export interface ModelColumn {
  name: string;
  type: TypeRef;
  primary: boolean;
  nullable: boolean;
  /** Absent in fragments older than the field. */
  sql?: ColumnSqlSpec;
}

/**
 * Join columns as the decorator states them or the runtime defaults them to a name. An absent `primaryKey` is the primary
 * key of the target (`belongsTo`, `forwardBelongsTo`) or of the owner (`hasMany`, `hasManyToMany`); an absent `foreignKey`
 * of a `hasManyToMany` is the target's primary key.
 */
export interface ModelRelation {
  name: string;
  kind: 'belongsTo' | 'hasMany' | 'hasManyToMany' | 'forwardBelongsTo';
  target: string;
  foreignKey?: string;
  primaryKey?: string;
  junction?: { model: string; sourceKey: string; targetKey: string };
}

/** What `@Tenant(options)` or `registerTenantModel(Model, options)` states. An absent member is the app's `tenancy.orm.*` default (`Manifest.tenancyDefaults`). */
export interface ModelTenant {
  isolation?: 'row' | 'schema';
  /** `false`: the model has no tenant column. */
  column?: string | false;
  rls?: boolean;
}

export interface ModelEntry {
  id: string; className: string; tableName: string; connection?: string;
  columns: ModelColumn[];  // declared via decorators / class fields only
  relations: ModelRelation[];
  indexes?: ModelIndex[];
  /** The `@Version` column. */
  version?: string;
  /** `@Model(table, { columns: 'exhaustive' })`: the model declares every column of its table (D19). */
  exhaustive?: true;
  /** The `@AccessResource` / `registerAccessResource` type, nearest registered class of the chain; omitted when the model is no access resource. */
  accessResource?: string;
  /** Set on a tenant model: its own `@Tenant`, its nearest tenant base class, or a `registerTenantModel` call; omitted on any other model. */
  tenant?: ModelTenant;
  source: SourceRef;
}
export interface MigrationEntry { id: string; className: string; connection: string; env?: string[]; file: string; mountedBy?: MountedBy; exported?: NotExported; source: SourceRef }
export interface ScheduleEntry { name: string; className: string; options: Record<string, unknown>; mountedBy?: MountedBy; exported?: NotExported; source: SourceRef }
export interface CliCommandEntry { name: string; className: string; description?: string; options: { flags: string; description?: string }[]; arguments: { name: string; description?: string }[]; parent?: string; mountedBy?: MountedBy; source: SourceRef }
export interface QueueMessageEntry { className: string; kind: 'job' | 'event'; payload: TypeRef; options: Record<string, unknown>; source: SourceRef }
/** A `@Workflow` class. A signal named `'*'` is a `waitForEvent` whose name is not a literal. */
export interface WorkflowEntry { name: string; version: number; className: string; signals: { name: string; permission?: string }[]; mountedBy?: MountedBy; exported?: NotExported; source: SourceRef }

/** A column of a row type: `ts` is the TypeScript type text without `null`/`undefined`. */
export interface SqlRowColumn { name: string; ts: string; nullable: boolean }

/**
 * One `sql` template of `@spinajs/orm`. `text` has one `?` per interpolation. `dynamic`: it interpolates a fragment or
 * `sql.raw`, so the text is not the statement. `declaredColumns`: the properties of `R` in `sql<R>`. `lists`: indexes of
 * interpolations bound to an array, each of which expands to several values.
 */
export interface ModelSqlQuery {
  id: string;
  text: string;
  placeholders: number;
  dynamic: boolean;
  declaredRow?: TypeRef;
  declaredColumns?: SqlRowColumn[];
  lists?: number[];
  connection?: string;
  source: SourceRef;
}

/**
 * What a database driver hands back to raw SQL, declared by the driver with `@SqlDialect`. `families`: the TS type of a
 * column of that family when it is not the model's type. `sum`/`avg`: by the argument's family; a family not listed is
 * `unknown`. `'unknown'` anywhere: the driver's answer depends on more than this profile knows.
 */
export interface SqlDialectProfile {
  /** What an app writes in `package.json#spinajs.orm.dialects`. */
  name: string;
  /** The `database` option of node-sql-parser. */
  grammar: string;
  /** How the driver sends the `?` of the `sql` tag: unchanged, `$1..` or `@p0..`. */
  placeholders: 'question' | 'dollar' | 'at-p0';
  families: Partial<Record<ColumnFamily, string>>;
  count: string;
  sum: Partial<Record<ColumnFamily, string>>;
  avg: Partial<Record<ColumnFamily, string>>;
  /** A comparison, `TRUE` or `FALSE` in a select list. */
  predicates: string;
  /** Families a live native type (lower case, size dropped) can hold; `migrate-diff` does not compare a type not listed. */
  nativeTypes?: { [nativeType: string]: ColumnFamily[] };
  /** Families whose live NOT NULL says nothing about the model. */
  untrustedNullability?: ColumnFamily[];
  /** The database compares unquoted identifiers ignoring case, so `migrate-diff` matches table and column names that way. */
  caseInsensitiveIdentifiers?: boolean;
  /** A text column's declared length is not enforced (sqlite stores it as TEXT), so re-stating one loses nothing. */
  unboundedText?: boolean;
  /** Altering a column rebuilds the table, which fails while foreign keys are enforced and another table references it. */
  alterColumnRebuildsTable?: boolean;
  /** A unique index can treat NULLs as equal (PostgreSQL 15+ `NULLS NOT DISTINCT`); only then does an `@Index` flagged `nullsNotDistinct` take part in the upsert target, and `migrate-diff` create such an index. */
  nullsNotDistinct?: boolean;
  /**
   * Which primary key columns the driver's `tableInfo()` reports `Unique` (what it reports, not whether the database enforces
   * uniqueness); an untargeted `onDuplicate()` conflicts on the `Unique` columns, or on the key when none is: `all` (default),
   * `none`, or `indexed`: only a single-column key whose unique index `tableInfo()` reads, which a key of the `rowidType` lacks.
   */
  uniquePrimaryKey?: 'all' | 'none' | 'indexed';
  /** The native type that makes a single-column primary key the table's rowid, for which `tableInfo()` finds no index. */
  rowidType?: string;
}

/** `drivers`: the `@Injectable` tokens of the class that declares the profile. */
export interface SqlDialectEntry { drivers: string[]; profile: SqlDialectProfile; source: SourceRef }

/**
 * `@Cacheable(options)` or `registerCacheable(Model, options)` of `@spinajs/cache-orm`: the cache tracks writes to the model's
 * table. `model` is a `ModelEntry.id`, also of a model another package declares; an option is recorded only as a literal.
 */
export interface CacheModelEntry { model: string; ttl?: number | string; partitionBy?: string[]; cache?: string; source: SourceRef }

/**
 * A personal-data declaration of `@spinajs/privacy`: `@PersonalData(options)` or `registerPersonalData(Model, column, options)`
 * when `column` is set; `@PersonalData.Model(options)` or `@DataSubject(options)` (`subject: true`) when it is absent.
 * `model` is a `ModelEntry.id`, also of a model another package declares; an option is recorded only as a literal.
 * `erasedValue` says only whether erasure writes a value per row (`unique`) or one literal value (`constant`), never the value.
 */
export interface PersonalDataEntry {
  model: string;
  column?: string;
  subject?: true;
  subjectType?: string;
  category?: string;
  erase?: 'blank' | 'delete';
  erasedValue?: 'unique' | 'constant';
  retention?: string;
  retentionFrom?: string;
  purpose?: string;
  source: SourceRef;
}

/** `route` is the id of the route's entry point in `authz.entryPoints` (`GET /invoices/:id`); `export` is the name a function tool is exported under, when it is. */
export type AiToolTarget =
  | { kind: 'route'; controller: string; handler: string; route: string }
  | { kind: 'service'; className: string; member: string }
  | { kind: 'function'; export?: string };

/** The resource a permission is checked on: of `type`, with its id taken from the argument `arg` or fixed as `id`. */
export interface AiToolResource { type: string; arg?: string; id?: string }

/** `permissions`: any one of them allows the call. `public`: the reason the tool needs none. */
export type AiToolAccessEntry = { permissions: string[]; resource?: AiToolResource; domain?: string } | { public: string };

/** One operation marked as a tool for AI agents. `inputSchema` and `outputSchema` are `$id`s in `schemas`. */
export interface AiToolEntry {
  name: string;
  target: AiToolTarget;
  effect: 'read' | 'write';
  origin: 'trusted' | 'untrusted';
  access?: AiToolAccessEntry;
  inputSchema?: string;
  outputSchema?: string;
  description?: string;
  title?: string;
  source: SourceRef;
}

export interface Diagnostic { code: string; severity: 'error' | 'warning' | 'info'; message: string; source?: SourceRef }

/**
 * Authorization facts of the package. In `entryPoints`, `access` uses the `PolicyRef[][]` form of routes (OR between groups,
 * AND inside) with the class and handler scopes already combined. An `AccessPolicy` ref (`SocketAccessPolicy` on a socket
 * handler) lists its permissions as `options`, then one
 * `{ allowAnonymous?: true; resource?: { type } | { model }; unfilteredInput?: string }` when anonymous callers reach the
 * check, a literal resource extractor names the type (or the model of `fromModel`), or the input skips the field filter
 * for the reason given. A route with no group is `[[{ type: 'Public', options: [reason] }]]` or
 * `[[{ type: 'AllowAnonymous' }]]` when it says so.
 */
export interface AuthzSection {
  /**
   * `relations[].typeColumn`: the column that names the principal type of an owner or a named relation; without it the
   * principal is a user. `relations[].nullable`: a `@Parent(type, { nullable: true })` column, which may hold no parent.
   * `relations[].unread`: those of the two the build could not read (`CMP001`); their absence then says nothing.
   * `column`, `target` and `name` are not covered: a parent target or an option column the build follows to a `let` or a
   * class may be a guess (a `CMP001` note marks it).
   */
  resources: Array<{ type: string; model: string; relations: Array<{ name: string; kind: 'parent' | 'owner' | 'self' | 'relation'; column: string; target?: string; typeColumn?: string; nullable?: true; unread?: Array<'typeColumn' | 'nullable'> }>; rls?: boolean | 'partial'; source: SourceRef }>;
  permissions: Array<{ name: string; declaredIn: 'config' | 'adapter' | 'model'; list?: boolean; fields?: boolean }>;
  entryPoints: Array<{ kind: 'route' | 'socket-command' | 'socket-event' | 'queue-handler' | 'schedule' | 'cli'; id: string; access: PolicyRef[][]; system?: string; source: SourceRef }>;
  /** AUTHZ0xx from the flow pass. */
  findings: Diagnostic[];
  ignores: Array<{ code: string; reason: string; source: SourceRef }>;
  /** What the flow pass covered: the entry points it analysed, those whose handler it could not find a body for, calls whose callee the program does not determine, calls into dependencies it does not follow, and unscoped queries of models another package declares. */
  flow: { entryPoints: number; unresolvedRoots: number; opaqueCalls: number; externalCalls: number; foreignModelQueries: number };
  /** Canonical PolicyIR of the app's `authz.ir.json` (`spinajs authz:compile`), as `spinajs build` read it. */
  ir?: string;
  /** SHA-256 hex of `ir`. */
  policyHash?: string;
}

/** The tenant scope established when the handler of an entry point starts. `each`: one run per active tenant, each in its own. `none`: no scope is guaranteed. */
export type EntryTenancy = 'required' | 'each' | 'none' | 'all';

export type TenancyEntryKind = 'route' | 'socket-command' | 'socket-event' | 'queue-handler' | 'schedule' | 'cli';

/** What the source states: a decorator of `@spinajs/tenancy-http` by name, or the `tenancy` option of `@Job` or `@Schedule`. */
export type TenancyDeclaration = 'TenantRoute' | 'NoTenant' | 'AllTenants' | 'carry' | 'required' | 'none' | 'each';

/** `model` is a `ModelEntry.id`, also of a model another package declares. */
export interface TenancyModel { model: string; tenant: ModelTenant; source: SourceRef }

export interface TenancyEntryPoint {
  kind: TenancyEntryKind;
  /** The `id` of the same entry point in `authz.entryPoints`. */
  id: string;
  tenancy: EntryTenancy;
  /** Absent: the entry point declares nothing. `tenancy` is then `none`, or `required` for a route when `TenantMiddleware` is mounted on every route without options. */
  declared?: TenancyDeclaration;
  /** Of `@AllTenants(reason)`; absent when the argument is not a string literal. */
  reason?: string;
  source: SourceRef;
}

/**
 * A call that leaves the tenant scope. `reason` is absent when the argument is not a string literal. `model` is the class
 * name of the model an `.acrossTenants()` builder is rooted at, when the function shows it. `mark`: code outside
 * `@spinajs/tenancy-orm` writes the across-tenants mark of a query itself, which leaves the scope with no reason (TEN008).
 */
export interface TenancyEscape { kind: 'acrossTenants' | 'runAcrossTenants' | 'mark'; reason?: string; model?: string; source: SourceRef }

export interface TenancyIgnore { code: string; reason: string; source: SourceRef }

/**
 * What an entry point of the package reaches, found by the flow pass: `query`, a statement on a tenant model outside every
 * tenant scope; `escape`, an `.acrossTenants()` or `runAcrossTenants()` call. Whether it is a finding depends on the entry
 * point's tenancy in the merged manifest (TEN010, TEN011). `model` is a class name, as in `TenancyEscape`.
 */
export interface TenancyReach {
  kind: 'query' | 'escape';
  entry: { kind: TenancyEntryKind; id: string };
  model?: string;
  /** The call path from the entry point's handler: `InvoicesController.open -> InvoiceService.open (injected)`. */
  path: string;
  source: SourceRef;
}

/** Tenancy facts. `entryPoints` lists every entry point the section covers: of the package in a fragment, of every package in a manifest. */
export interface TenancySection {
  models: TenancyModel[];
  entryPoints: TenancyEntryPoint[];
  escapes: TenancyEscape[];
  ignores: TenancyIgnore[];
  /** Omitted when empty. */
  reaches?: TenancyReach[];
}

export interface ManifestFragment {
  manifestVersion: typeof MANIFEST_VERSION;
  package: {
    name: string; version: string; entry: string /* relative to package root, e.g. lib/index.js */; outDir: string /* from tsconfig, maps src/x.ts to <outDir>/x.js */;
    /** Built files of `src/config/**`, relative to `outDir` (`config/x.js`). Absent in fragments older than the field. */
    configFiles?: string[];
  };
  services: ServiceEntry[]; values: ValueEntry[];
  controllers: ControllerEntry[]; socketControllers: SocketControllerEntry[]; socketContracts: SocketContractEntry[];
  /** Controllers nothing mounts (abstract, or outside the declared dirs); a subclass inherits their routes. Omitted when empty. */
  controllerBases?: ControllerEntry[];
  /** The same for socket controllers: abstract, undecorated or outside the declared dirs. Omitted when empty. */
  socketControllerBases?: SocketControllerEntry[];
  /** Omitted when empty, which it is for a package built with decorator metadata. */
  classProperties?: ClassPropertiesEntry[];
  configModules: ConfigModuleEntry[]; configUsages: ConfigUsageEntry[];
  models: ModelEntry[]; migrations: MigrationEntry[]; schedules: ScheduleEntry[]; commands: CliCommandEntry[]; queueMessages: QueueMessageEntry[];
  /** Omitted when there are none. */
  workflows?: WorkflowEntry[];
  /** Omitted when there are none; only an app built with its dirs has any. */
  scanFiles?: ScanFile[];
  /** Omitted when the package has no `sql` template. */
  sqlQueries?: ModelSqlQuery[];
  /** Omitted when the package declares no SQL dialect. */
  sqlDialects?: SqlDialectEntry[];
  /** Omitted when the package declares no cacheable model. */
  cacheModels?: CacheModelEntry[];
  /** Omitted when the package declares no personal data. */
  personalData?: PersonalDataEntry[];
  /** Absent in fragments older than the field, and when the package marks no tool for AI agents. */
  aiTools?: AiToolEntry[];
  /** Omitted when the package declares no resource, permission, entry point or ignore. */
  authz?: AuthzSection;
  /** Omitted when the package declares no tenant model, entry-point tenancy, escape or ignore. */
  tenancy?: TenancySection;
  schemas: Record<string, unknown>;   // $id → JSON Schema
  diagnostics: Diagnostic[];
}

export interface Manifest extends Omit<ManifestFragment, 'package'> {
  app: { name: string; version: string; root: string; outDir: string };
  packages: { name: string; version: string; entry: string; outDir: string; fragment: string; configFiles?: string[] }[];
  /** The `APP_ENV` the build read the app's `system.dirs` under. Omitted by a build without configuration. */
  buildEnv?: string;
  /** `false` for `spinajs build --no-schemas`: the app's own types then have no schemas, its socket contracts included. */
  schemaDerivation?: false;
  /**
   * `http.routes.middlewares` of the build's configuration, by type name, in config order: mounted on every route before the
   * controller's and the route's own, unless one of those declares the same type. Never the values of their options (config
   * values may hold secrets or objects that do not serialize), only `withOptions`. Omitted by a build without configuration or with none.
   */
  globalRouteMiddlewares?: GlobalMiddlewareRef[];
  /** `isolation`, `column` and `rls` of `tenancy.orm` in the build's configuration: what a tenant model that states none gets. Omitted by a build without configuration or with none of them. */
  tenancyDefaults?: ModelTenant;
  /** Version of `@spinajs/compiler` that built the manifest; `manifest:diff` warns when base and head differ. Absent in manifests older than the field. */
  compilerVersion?: string;
  generatedAt: string;
  hash: string;                        // sha256 of canonical JSON with `hash`, `generatedAt` and `compilerVersion` blanked
}
