/* eslint-disable @typescript-eslint/no-empty-function */
import { ResolveType } from './enums.js';
import { Class, Factory, InferClassOrFactory, InferTypedArray, ResolveResult, ResolveArrayResult } from './types.js';
import { EventEmitter } from './events.js';
import { ChainArray, TypedArray } from './array.js';
import { Registry } from './registry.js';
import { ContainerCache } from './container-cache.js';
import type { Token } from './token.js';

export interface IInstanceCheck {
  __checkInstance__(creationOptions: any): boolean;
}

/**
 * Class info structure
 */
export class ClassInfo<T> {
  /**
   * Full file path of loaded class
   */
  public file: string;
  /**
   * Class name
   */
  public name: string;
  /**
   * Javascript class object
   */
  public type: any;

  /**
   * Resolved instance
   */
  public instance?: T;
}

export interface ChildOptions {
  /** Singletons resolved through this child are owned by the child, even when registered in an ancestor. */
  isolateSingletons?: boolean;
}

export interface ContainerSnapshot {
  readonly registry: ReadonlyMap<string, unknown[]>;
  readonly values: ReadonlyMap<string, unknown[]>;
  readonly cache: ReadonlyMap<string, unknown[]>;
  readonly listeners: ReadonlyMap<string | symbol, ((...args: unknown[]) => void)[]>;
}

export interface ContainerCacheStats {
  size: number;
  entries: string[];
  childrenCount: number;
}

/**
 * Decides whether a registration takes part in a list resolved for `context` ( `Array.ofType(T).for(context)` ).
 * Declared through a method so a condition over a narrower context can be stored beside the others: the context
 * type is not checked against the one the list is resolved for.
 */
export type RegistrationCondition<C = unknown> = { condition(context: C): boolean }['condition'];

export interface RegisterOptions<C = unknown> {
  /** Re-registering a class of the same name moves it to the last position (last registered wins) instead of keeping its first position. */
  replace?: boolean;

  /** Unset: the registration is in every list. The latest registration of an implementation under a key decides it. */
  when?: RegistrationCondition<C>;
}

/**
 * Interface to describe DI binding behaviour
 */
export interface IBind {
  /**
   * `as` binding (alias)
   *
   * @param type - base class that is being registered
   */
  as<C = unknown>(type: Class<unknown> | string, options?: RegisterOptions<C>): this;

  /** Same as `as(token.key)`. */
  asToken<T, C = unknown>(token: Token<T>, options?: RegisterOptions<C>): this;

  /**
   * self bind, class should be resolved by its name. Its default behaviour.
   */
  asSelf(): this;

  /**
   * Registers as value, it wont be resolved or called, just stored as is in container
   * @param type - name of type / key after whitch implementation will be resolved
   * @param override - if true, any value registered before is overriden by new one
   */
  asValue(type: string, override: boolean): this;
  asValue(type: string): this;

  /**
   *
   * Add plain value to container, value is stored in hashmap for quick access
   * eg. we have multiple value converters and we wanc o(1) access, instead searching for
   * converter for specific type
   *
   * @param type - name of added value
   * @param key - hashmap key
   */
  asMapValue(type: string, hashKey: string): this;

  /**
   * Registers object as single instance ( singleton )
   */
  singleInstance(): this;
}

/**
 * One registration of a service found while walking a container and its ancestors,
 * with the container that registered it.
 */
export interface IChainRegistration {
  type: Class<unknown> | Factory<unknown>;
  container: IContainer;
}

/**
 * A chain mixes implementations: an AsyncService base always yields a promise, any other
 * base yields one whenever an element is async.
 */
export type ResolveChainResult<T> = T extends AsyncService ? Promise<T[]> : T[] | Promise<T[]>;

export interface ResolvableObject {
  [key: string]: any;
}

export interface IContainer extends EventEmitter {
  Cache: ContainerCache;
  Registry: Registry;
  Parent: IContainer | undefined;

  clear(): void;
  clearRegistry(): void;
  clearCache(): void;

  register<T>(implementation: Class<T> | Factory<T> | ResolvableObject): IBind;
  unregister<T>(implementation: string | Class<T> | Factory<T> | ResolvableObject): void;
  /**
   * Removes `implementation` itself ( by identity ) from the registrations of `type` in this container.
   */
  unregister<T>(type: string | Class<T>, implementation: Class<unknown> | Factory<unknown> | ResolvableObject): void;
  uncache<T>(source: string | Class<T> | TypedArray<T>, parent?: boolean): void;

  child(options?: ChildOptions): IContainer;
  get<T>(service: Token<T>, parent?: boolean): T | undefined;
  get<T>(service: TypedArray<T>, parent?: boolean): T[] | null;
  get<T>(service: string | Class<T>, parent?: boolean): T | null;
  get<T>(service: string | Class<T> | TypedArray<T>, parent?: boolean): T | T[] | null;
  /**
   * For `Array.chainOf(T)`: the registrations merged across this container and all its ancestors,
   * in the order `resolve(Array.chainOf(T))` returns their instances; `parent` is ignored.
   */
  getRegisteredTypes<T>(service: string | Class<T> | TypedArray<T>, parent?: boolean): Array<Class<unknown> | Factory<unknown>>;

  isResolved<T>(service: string | Class<T> | Token<T>, parent?: boolean): boolean;

  /**
   * True when `instance` sits in this container's cache ( with `parent`, also in an ancestor's ), i.e. DI owns it.
   */
  isCached(instance: unknown, parent?: boolean): boolean;
  hasRegistered<T>(service: Class<T> | string | TypedArray<T> | Token<T>, parent?: boolean): boolean;

  /**
   * True when something other than `type` itself is registered under `type`: a class registered as itself
   * ( e.g. an abstract contract ) does not count, a subclass or a factory does.
   */
  hasImplementation<T>(type: Class<T> | string, parent?: boolean): boolean;
  hasRegisteredType<T>(source: Class<any> | string | TypedArray<any>, type: Class<T> | string | TypedArray<T> | object, parent?: boolean): boolean;

  /**
   * The class `resolve(type)` creates, with every class registered over another followed; nothing is created.
   * `undefined` when a factory creates the instance, or when nothing is registered under a string.
   */
  getImplementation<T>(type: Class<T> | string): Class<T> | undefined;

  resolve<T>(type: Token<T>): T;
  resolve<T>(type: Token<T>, options: unknown[]): T;
  resolve<T>(type: string, options?: unknown[], check?: boolean): T;
  resolve<T>(type: string, check?: boolean): T;
  resolve<T>(type: Class<T> | Factory<T>, check?: boolean): ResolveResult<T>;
  resolve<T>(type: Class<T> | Factory<T>, options?: unknown[] | boolean, check?: boolean): ResolveResult<T>;
  resolve<T>(type: ChainArray<T>, check?: boolean): ResolveChainResult<T>;
  resolve<T>(type: ChainArray<T>, options?: unknown[] | boolean, check?: boolean): ResolveChainResult<T>;
  resolve<T>(type: TypedArray<T>, check?: boolean): ResolveArrayResult<T>;
  resolve<T>(type: TypedArray<T>, options?: unknown[] | boolean, check?: boolean): ResolveArrayResult<T>;
  resolve<T extends Class<any> | Factory<any>>(type: T, options?: unknown[] | boolean, check?: boolean): ResolveResult<InferClassOrFactory<T>>;
  resolve<T extends TypedArray<any>>(type: T, options?: unknown[] | boolean, check?: boolean): ResolveArrayResult<InferTypedArray<T>>;
  resolve<T extends Class<any> | Factory<any>>(type: T, check?: boolean): ResolveResult<InferClassOrFactory<T>>;
  resolve<T extends TypedArray<any>>(type: T, check?: boolean): ResolveArrayResult<InferTypedArray<T>>;
  resolve(type: Class<any> | TypedArray<any> | string, options?: unknown[] | boolean, check?: boolean): unknown;

  /**
   * Resolves `type` only when it is registered (here or in an ancestor), otherwise returns `undefined`.
   * Unlike `resolve`, it never falls back to instantiating the class itself.
   */
  resolveOptional<T>(type: Token<T>, options?: unknown[]): T | undefined;
  resolveOptional<T>(type: string, options?: unknown[]): T | undefined;
  resolveOptional<T>(type: Class<T>, options?: unknown[]): ResolveResult<T> | undefined;

  /**
   * Names of the registrations of `base` across this container and its ancestors (`Array.chainOf(base)`),
   * nearest container last, without repeats. A factory goes by its function name; an anonymous one is left out.
   */
  getRegisteredNames(base: Class<unknown>): string[];

  /**
   * The registration of `base` named `name`, nearest container first (see `getRegisteredNames`).
   * A factory is called with this container and its result is returned as is, undefined included. A class
   * resolves through DI, so its lifetime applies, in the container that registered it; a PerChildContainer
   * class resolves in this container.
   *
   * @throws ServiceNotFound when no registration has that name
   */
  resolveNamed<T>(base: Class<T>, name: string): Promise<T>;

  dispose(options?: IDisposeOptions): Promise<void>;

  /** The registrations, values, cached instances and listeners of this container, copied. */
  snapshot(): ContainerSnapshot;
  /**
   * Waits for resolutions in flight and disposes the children created and every Service cached since the snapshot, latest first,
   * while the state they were created in is still live. What a dispose() resolves is disposed right after it ( at most 5 nested
   * generations ). Services disposed earlier stay cached until the swap, so a dispose() may get an already disposed one. Then puts
   * registry, values ( Map contents included ), cache and listeners back in one step. Resolutions started after it returns are not tracked.
   * Children that predate the snapshot are kept, with what was resolved into them since.
   *
   * @throws RestoreIncomplete when resolutions kept starting ( 10 rounds, or 10 settle passes in a row ). The state is put back first;
   * the resolutions still in flight are named, and each is disposed when it finishes instead of being cached.
   */
  restore(snapshot: ContainerSnapshot): Promise<void>;

  getCacheStats(): ContainerCacheStats;

  /** With `record: false` nothing is consulted or marked for the boot checks: a property the decorator alone types gets that class, an untyped one throws. */
  extractDescriptor(type: Class<unknown>, options?: { record?: boolean }): IInjectDescriptor<unknown>;

  /** What this container itself registered (not its ancestors): every key with its implementations, injections and runtime state. */
  describe(): ContainerDescription;
}

export interface IDisposeOptions {
  /**
   * Also call `dispose()` on cached instances that are not a `Service` ( once each ), in this container and its children.
   */
  plainOwners?: boolean;
}

/**
 * Injection description definition structure
 */
export interface IInjectDescriptor<T> {
  inject: IToInject<T>[];
  resolver: ResolveType;
}

export interface IToInject<T> {
  inject: Class<T> | TypedArray<T>;
  autoinject: boolean;
  autoinjectKey: string | symbol;

  /**
   * additional data passed to DI when resolving
   */
  data?: any;

  /**
   * Additional options passed to resolved options
   */
  options?: any;

  /**
   * Callback used to resolve service
   * name of service we want to resolve
   * eg. we have multiple \@injectable registered
   * and we want specific one
   *
   * It is specifically for use with configuration module
   * where services can be changed in configuration files
   * and allows to use @AutoinjectService() decorator
   */
  serviceFunc?: (data: string | any[], container: IContainer) => IServiceFuncResult | IServiceFuncResult[] | undefined;
  mapFunc?: (x: any) => string | undefined;
  /**
   * Builds the injected value itself, from `data` and the resolving container; it may return a promise.
   * When set, `inject`, `serviceFunc` and `mapFunc` are not used to resolve it.
   */
  resolveFunc?: (data: any, container: IContainer) => unknown;

  /**
   * The decorator named no type and the build emits no decorator metadata: when the owner is resolved, the container
   * asks the {@link IPropertyTypeResolver} what `property` declares and injects what `bind(type, isList)` describes.
   * `explicit` is the class the decorator names: only the metadata could tell whether the property is a list of it.
   */
  pendingType?: { property: string | symbol; explicit?: Class<unknown>; bind: (type: Class<unknown>, isList: boolean) => IToInject<unknown> };

  /** Set by `@LazyInject`: the property resolves on every read. */
  lazy?: true;

  /** Set by `@Autoinject(T, { optional: true })`: `undefined` when nothing is registered. */
  optional?: true;
}

/** `type` is absent when the build could not record one; `array`: the property is an array or a map. */
export interface IDeclaredPropertyType {
  type?: Class<unknown>;
  array: boolean;
}

/**
 * What a build without decorator metadata does not record ( the manifest has it ). Synchronous: a sync service must
 * stay sync on its first resolve, so whatever answers has its classes loaded during boot.
 */
export interface IPropertyTypeResolver {
  typeOf(owner: Class<unknown>, property: string, container: IContainer): IDeclaredPropertyType | undefined;
}

export interface IMappableService {
  ServiceName: string;
}

export interface IServiceFuncResult {
  service: string;
  options?: any;
}

export interface IResolvedInjection {
  instance: unknown;
  autoinject: boolean;
  autoinjectKey: string | symbol;
}

/**
 * Interface to describe DI resolve strategies. Strategies are used do
 * do some work at object creation eg. initialize objects that inherits from same class
 * specific way but without need for factory function.
 *
 *
 * @see FrameworkModuleSyncService implementation
 */
// export interface IStrategy {
//     resolve: (target: any, container: IContainer) => void;
// }

// export interface IAsyncStrategy {
//     resolveA: (target: any, container: IContainer) => Promise<void>;
// }

/**
 * Marks a class whose resolve can give a promise although it is no `AsyncService`, e.g. one with an async
 * dependency such as `@AutoinjectNamedService`. The types cannot see dependencies, so the class declares it:
 * `declare readonly [ResolvesAsync]: true;`. Its resolve is then typed `T | Promise<T>`: a promise while the
 * dependencies resolve, the instance once it is cached.
 */
export const ResolvesAsync: unique symbol = Symbol('ResolvesAsync');

export interface IResolvesAsync {
  readonly [ResolvesAsync]: true;
}

export class Service {
  protected resolved = false;
  public get Resolved(): boolean {
    return this.resolved;
  }

  /**
   * Use to dispose service, relase all resources, stop timers etc.
   *
   */
  public async dispose() {}
}

export abstract class SyncService extends Service {
  public resolve() {
    this.resolved = true;
  }
}

export class AsyncService extends Service {
  /* eslint-disable */
  public async resolve(): Promise<void> {
    this.resolved = true;
  }
}

export abstract class Bootstrapper {
  public abstract bootstrap(): Promise<void> | void;
}

export interface IAutoinjectOptions<T> {
  mapFunc?: (x: T) => string;
  options?: any;
  /** Resolve as `resolve(type, true)`: fail when nothing is registered instead of building the type itself. */
  check?: boolean;
  /** Resolve as `resolveOptional(type)`: `undefined` when nothing is registered. */
  optional?: boolean;
}

/** `@spinajs/manifest`'s `Lifetime` for classes, plus what a factory or a value registration is. */
export type ServiceLifetime = 'singleton' | 'new-instance' | 'per-child' | 'per-instance' | 'per-instance-check' | 'factory' | 'value';

export interface InjectionDescription {
  /** The DI key; for `Array.ofType(T)` or `Array.chainOf(T)` the key of `T`, with `array` set. */
  token: string;
  kind: 'ctor' | 'property' | 'lazy';
  optional: boolean;
  array: boolean;
  /** Injected as a Map keyed by `mapFunc`. */
  mapped?: boolean;
  property?: string;
}

export interface ImplementationDescription {
  name: string;
  kind: 'class' | 'factory' | 'value';
  lifetime: ServiceLifetime;
  /** An instance of the class sits in this container's cache. */
  instantiated: boolean;
  async: boolean;
  injects: InjectionDescription[];
  /** Why the injections could not be read (a property nothing types); the class is listed without them. */
  error?: string;
}

export interface ServiceDescription {
  token: string;
  /** A resolution of this key is in flight. */
  resolving: boolean;
  implementations: ImplementationDescription[];
}

export interface ContainerDescription {
  services: ServiceDescription[];
}
