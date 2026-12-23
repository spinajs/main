# Inspecting a container

`container.describe()` lists what a container registered: every key with its implementations, their lifetimes, what they inject and whether they are built. Use it for a debug page, a startup check or a test of the wiring. It builds nothing and changes nothing.

## How it works

1. `describe()` reads the container's own registry. Registrations of an ancestor are not included; call `describe()` on `container.Parent` for them.
2. For each class it reads the injection descriptor, as a resolve would, but without asking for the types of properties the build did not record.
3. It returns a `ContainerDescription`, `{ services: ServiceDescription[] }`, sorted by key.

## What it returns

`ServiceDescription`, one per key:

| Field | Type | Meaning |
| --- | --- | --- |
| `token` | `string` | The key: a class name or a string |
| `resolving` | `boolean` | An async resolve of the key, or of a class registered under it, is in flight |
| `implementations` | `ImplementationDescription[]` | In registration order; a single resolve takes the last |

`ImplementationDescription`:

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | `string` | The class name, the factory's function name (`''` for an inline arrow function), or the key of a value |
| `kind` | `'class' \| 'factory' \| 'value'` | How it was registered |
| `lifetime` | `ServiceLifetime` | `'singleton'`, `'new-instance'`, `'per-child'`, `'per-instance'`, `'per-instance-check'`, `'factory'` or `'value'` |
| `instantiated` | `boolean` | This container's cache holds an instance of the class; always `true` for a value |
| `async` | `boolean` | The class extends `AsyncService`. A class that is async only through a dependency gives `false` |
| `injects` | `InjectionDescription[]` | What the class injects, inherited entries included |
| `error` | `string`, optional | Why `injects` could not be read, eg. a property nothing types |

`InjectionDescription`:

| Field | Type | Meaning |
| --- | --- | --- |
| `token` | `string` | The injected key; for a list, the key of its elements |
| `kind` | `'ctor' \| 'property' \| 'lazy'` | `@Inject`, `@Autoinject` or `@LazyInject` |
| `property` | `string`, optional | The property name; absent for a constructor argument |
| `optional` | `boolean` | `@Autoinject` with `{ optional: true }` |
| `array` | `boolean` | A list: `Array.ofType` or `Array.chainOf` |
| `mapped` | `true`, optional | A list injected as a `Map` with `mapFunc` |

For a [custom injection decorator](11-custom-injection-decorators.md) with a `resolveFunc`, `token` is whatever class the decorator put in `inject`.

## Other read-only views

| Call | Returns |
| --- | --- |
| `container.getCacheStats()` | `ContainerCacheStats`: `size` (cached instances), `entries` (their keys) and `childrenCount`. The container caches itself, so a new one has size 1. A `childrenCount` that keeps growing means that child containers are not disposed |
| `container.Cache.getResolutionStats()` | `{ cacheSize, activeResolutions, resolutionKeys }`: the keys being resolved now, eg. to find a startup that hangs. `@PerInstanceCheck()` classes are not counted |
| `container.extractDescriptor(type, { record: false })` | The merged injection entries and lifetime of one class. Without `record: false`, a property typed by its decorator alone is noted for the manifest check at boot |
| `container.isCached(instance)` | `true` when this container holds `instance` |

## Examples

### Fail at startup when a contract has no implementation

```ts sample
import { Autoinject, DI, IContainer, Injectable } from '@spinajs/di';

abstract class PaymentGateway {
  public abstract charge(cents: number): Promise<string>;
}

@Injectable()
class CheckoutService {
  @Autoinject(PaymentGateway, { check: true })
  protected Gateway: PaymentGateway;

  public pay(cents: number) {
    return this.Gateway.charge(cents);
  }
}

/** Constructor and property injections of `container` that no registration provides. */
function missingInjections(container: IContainer): string[] {
  const missing: string[] = [];
  for (const service of container.describe().services) {
    for (const implementation of service.implementations) {
      for (const injection of implementation.injects) {
        if (!injection.optional && !injection.array && !container.hasRegistered(injection.token)) {
          missing.push(`${implementation.name} -> ${injection.token}`);
        }
      }
    }
  }
  return missing;
}

console.log(CheckoutService.name, missingInjections(DI.RootContainer));
// CheckoutService [ 'CheckoutService -> PaymentGateway' ]
```

An injected class that is registered nowhere is not always a mistake: the container builds a concrete class without a registration. Limit such a check to the contracts of your app.

## Related

- [Child containers](05-child-containers.md#container-api): the other container members.
- [Replace dependencies in tests](recipes/07-replace-dependencies-in-tests.md): `describe()` in a test.
- [Utilities and types](15-utilities-and-types.md#container-internals): the `Registry` and `ContainerCache` members.
