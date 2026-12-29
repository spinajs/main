import { pathToFileURL } from 'node:url';
import { Container } from './container.js';
import { ChildOptions, ContainerSnapshot, IBind, IContainer, IDisposeOptions, ResolvableObject, ResolveChainResult } from './interfaces.js';
import { Class, InferClass, InferTypedArray, ResolveResult, ResolveArrayResult, Factory } from './types.js';
import { ChainArray, TypedArray } from './array.js';
import { token } from './token.js';
import type { Token } from './token.js';

/**
 * App main DI container
 */
export const RootContainer: IContainer = new Container();

export const on = RootContainer.on.bind(RootContainer);
export const addListener = RootContainer.addListener.bind(RootContainer);
export const once = RootContainer.once.bind(RootContainer);
export const removeListener = RootContainer.removeListener.bind(RootContainer);
export const off = RootContainer.off.bind(RootContainer);
export const removeAllListeners = RootContainer.removeAllListeners.bind(RootContainer);
export const setMaxListeners = RootContainer.setMaxListeners.bind(RootContainer);
export const getMaxListeners = RootContainer.getMaxListeners.bind(RootContainer);
export const listeners = RootContainer.listeners.bind(RootContainer);
export const rawListeners = RootContainer.rawListeners.bind(RootContainer);
export const emit = RootContainer.emit.bind(RootContainer);
export const listenerCount = RootContainer.listenerCount.bind(RootContainer);
export const prependListener = RootContainer.prependListener.bind(RootContainer);
export const prependOnceListener = RootContainer.prependOnceListener.bind(RootContainer);
export const eventNames = RootContainer.eventNames.bind(RootContainer);

/**
 * ===========================================================================
 */

/**
 * Clears root container registry and cache.
 */
export function clear() {
  RootContainer.clearCache();
  RootContainer.clearRegistry();
}

/**
 * Clears out root registry ( registered types in root container )
 */
export function clearRegistry() {
  RootContainer.clearRegistry();
}

/**
 * Cleart ous root cache ( all resolved types )
 */
export function clearCache() {
  RootContainer.clearCache();
}

export async function dispose(options?: IDisposeOptions) {
  await RootContainer.dispose(options);
}

export function snapshot(): ContainerSnapshot {
  return RootContainer.snapshot();
}

export async function restore(snapshot: ContainerSnapshot): Promise<void> {
  await RootContainer.restore(snapshot);
}

/**
 * Register class/interface to DI root container. If
 * @param type - interface object to register
 * @throws {@link InvalidArgument} if type is null or undefined
 */
export function register<T>(type: Class<T> | Factory<T> | ResolvableObject): IBind {
  return RootContainer.register(type);
}

export function unregister<T>(type: string | Class<T> | Factory<T> | ResolvableObject): void;
export function unregister<T>(type: string | Class<T>, implementation: Class<unknown> | Factory<unknown> | ResolvableObject): void;
export function unregister<T>(type: string | Class<T> | Factory<T> | ResolvableObject, implementation?: Class<unknown> | Factory<unknown> | ResolvableObject): void {
  if (implementation === undefined) {
    RootContainer.unregister(type);
  } else {
    RootContainer.unregister(type as string | Class<T>, implementation);
  }
}

export function uncache<T>(type: string | Class<T> | TypedArray<T>, parent?: boolean): void {
  RootContainer.uncache(type, parent);
}

/**
 * Resolves specified type from root container.
 *
 * @param type - class to resolve
 * @param options - optional parameters passed to class constructor
 * @param check - throw when nothing is registered under the type, instead of building the type itself
 * @throws {@link InvalidArgument} if type is null or undefined
 */
export function resolve<T>(type: Token<T>, options?: unknown[]): T;
export function resolve<T>(type: string, options?: unknown[], check?: boolean): T;
export function resolve<T>(type: string, check?: boolean): T;
export function resolve<T>(type: Class<T>, check?: boolean): ResolveResult<T>;
export function resolve<T>(type: Class<T>, options?: unknown[] | boolean, check?: boolean): ResolveResult<T>;
export function resolve<T>(type: ChainArray<T>, check?: boolean): ResolveChainResult<T>;
export function resolve<T>(type: ChainArray<T>, options?: unknown[] | boolean, check?: boolean): ResolveChainResult<T>;
export function resolve<T>(type: TypedArray<T>, check?: boolean): ResolveArrayResult<T>;
export function resolve<T>(type: TypedArray<T>, options?: unknown[] | boolean, check?: boolean): ResolveArrayResult<T>;
export function resolve<T extends Class<any>>(type: T, check?: boolean): ResolveResult<InferClass<T>>;
export function resolve<T extends TypedArray<any>>(type: T, check?: boolean): ResolveArrayResult<InferTypedArray<T>>;
export function resolve<T extends Class<any>>(type: T, options?: unknown[] | boolean, check?: boolean): ResolveResult<InferClass<T>>;
export function resolve<T extends TypedArray<any>>(type: T, options?: unknown[] | boolean, check?: boolean): ResolveArrayResult<InferTypedArray<T>>;
export function resolve(type: Class<any> | TypedArray<any> | string | Token<unknown>, options?: unknown[] | boolean, check?: boolean): unknown {
  return RootContainer.resolve(type as any, options, check);
}

/**
 * Gets already resolved service from root container.
 *
 * @param serviceName - name of service to get
 */
export function get<T>(serviceName: Token<T>): T | undefined;
export function get<T>(serviceName: TypedArray<T>): T[] | null;
export function get<T>(serviceName: string | Class<T>): T | null;
export function get<T>(serviceName: string | Class<T> | TypedArray<T> | Token<T>): T | T[] | null | undefined {
  return RootContainer.get(serviceName as string) as T;
}

/**
 *
 * Returns list of types registered at given type, eg. all types/services registered under BaseService
 *
 * @param type - base type to check
 */
export function getRegisteredTypes<T>(type: TypedArray<T>): Array<Class<unknown> | Factory<unknown>>;
export function getRegisteredTypes<T>(type: string | Class<T>): Class<T>[];
export function getRegisteredTypes<T>(type: string | Class<T> | TypedArray<T>): Array<Class<unknown> | Factory<unknown>> {
  return RootContainer.getRegisteredTypes(type);
}

/**
 * Checks if service is already resolved and exists in container cache.
 * NOTE: check is only valid for classes that are singletons.
 *
 * @param service - service name or class to check
 */
export function has<T>(service: string | Class<T> | Token<T>): boolean {
  return RootContainer.isResolved(service);
}

/**
 * Checks if service is registered in container.
 *
 * @param service - service class object to check
 */
export function check<T>(service: Class<T> | string | Token<T>): boolean {
  return RootContainer.hasRegistered(service);
}

/**
 * Checks if something other than `type` itself is registered under `type` in the root container,
 * e.g. an implementation of an abstract contract.
 */
export function hasImplementation<T>(type: Class<T> | string): boolean {
  return RootContainer.hasImplementation(type);
}

/**
 * Checks if specific service is registered in container.
 * Eg. we can have multiple drivers registered for queue connections with different protocol implementations
 * and we want to check if specific driver is registered
 *
 * @param source - source class to check ( eg. base class )
 * @param type - specific type to check eg. base class implementation
 */
export function checkType<T>(source: Class<any> | string | TypedArray<any>, type: Class<T> | string | TypedArray<T> | object): boolean {
  return RootContainer.hasRegisteredType(source, type);
}

/**
 * Creates child DI container.
 *
 */
export function child(options?: ChildOptions): IContainer {
  return RootContainer.child(options);
}

/**
 * Injectable module loader seam. When a service is registered under
 * `__module_loader__` it takes over dynamic module loading entirely. This is
 * the browser / bundler escape hatch: no `require`, no bare dynamic import of a
 * file path — a DI-provided loader decides how ( and whether ) to load a module.
 */
export interface IModuleLoader {
  load(module: string): Promise<unknown>;
}

/** Optional module loader; when registered it replaces dynamic `import()` in `__spinajs_require__`. */
export const MODULE_LOADER = token<IModuleLoader>('__module_loader__');

export async function __spinajs_require__(module: string): Promise<unknown> {
  // DI seam first: if an explicit module loader is registered, delegate to it.
  const loader = RootContainer.get(MODULE_LOADER);
  if (loader) {
    return loader.load(module);
  }

  // @vite-ignore keeps bundlers from trying to statically analyse / bundle
  // a runtime file path ( never reached in the browser — no file sources ).
  const specifier = module.startsWith('file://') ? module : pathToFileURL(module).href;
  const result = (await import(/* @vite-ignore */ specifier)) as { default?: unknown };
  return result.default ?? result;
}
