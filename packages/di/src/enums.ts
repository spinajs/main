/**
 * How to resolve class
 */
export enum ResolveType {
  /**
   * Application wise single instance. Default behaviour
   */
  Singleton,

  /**
   * New instance every time is requested
   */
  NewInstance,

  /**
   * New instance per child DI container.
   */
  PerChildContainer,

  /**
   * Only one instance with given name can exists of the same service.
   * The number is fixed: two versions of this package can share class metadata in one process.
   */
  PerInstanceCheck = 4,
}
