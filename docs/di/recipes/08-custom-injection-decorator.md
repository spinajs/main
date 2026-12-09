# Write your own injection decorator

When a property needs something no registration provides directly (a feature flag, a value computed from another service, a per-class logger), write a property decorator with `AddDependencyForProperty` and a `resolveFunc`. The container calls it when it builds the object, in the resolving container, so child-container overrides apply. `@Config` in `@spinajs/configuration` is built this way.

## When to use

- A value comes from a service lookup: `@FeatureFlag('new-checkout')` instead of injecting the flag service and calling it in every method.
- The value depends on the class that declares the property, eg. a logger named after it.
- Your team wants a lifetime under a domain name, eg. `@PerRequest()`.

## What you need

- Packages: `@spinajs/di`

## Steps

1. Write a function that returns `AddDependencyForProperty(callback)`. The callback receives the class's injection descriptor and the property name.
2. In the callback, push an `IToInject` entry: `autoinject: true`, the property name as `autoinjectKey`, serializable arguments in `data`, and a `resolveFunc(data, container)` that returns the value.
3. In `resolveFunc`, resolve what you need from the `container` argument, never from `DI`, so a child container's registrations are used. Return a promise for async work; return `Promise.reject(err)` to fail.
4. Use the decorator on a property. The value is there in methods and in `resolve()`, not in the constructor.

```ts sample
import { AddDependencyForProperty, DI, IContainer, IInjectDescriptor, Injectable, NewInstance } from '@spinajs/di';

abstract class FeatureFlags {
  public abstract isOn(flag: string): boolean;
}

@Injectable(FeatureFlags)
class StaticFlags extends FeatureFlags {
  protected readonly on = new Set(['new-checkout']);

  public isOn(flag: string) {
    return this.on.has(flag);
  }
}

/** Injects whether `flag` is on, read from the FeatureFlags of the resolving container. */
function FeatureFlag(flag: string) {
  return AddDependencyForProperty((descriptor: IInjectDescriptor<unknown>, _target, propertyKey) => {
    descriptor.inject.push({
      autoinject: true,
      autoinjectKey: propertyKey,
      inject: Boolean,
      data: flag,
      resolveFunc: (data: string, container: IContainer) => container.resolve(FeatureFlags).isOn(data),
    });
  });
}

// Built per request, in the container of the tenant that asks for it.
@NewInstance()
class CheckoutPage {
  @FeatureFlag('new-checkout')
  protected NewCheckout: boolean;

  @FeatureFlag('one-click-pay')
  protected OneClickPay: boolean;

  public render() {
    return `${this.NewCheckout ? 'new' : 'classic'} checkout, one-click ${this.OneClickPay ? 'on' : 'off'}`;
  }
}

// A beta tenant turns on one more flag, in its own container only.
class BetaFlags extends StaticFlags {
  public isOn(flag: string) {
    return flag === 'one-click-pay' || super.isOn(flag);
  }
}

const beta = DI.child();
beta.register(BetaFlags).as(FeatureFlags);

console.log(DI.resolve(CheckoutPage).render());
console.log(beta.resolve(CheckoutPage).render());
// new checkout, one-click off
// new checkout, one-click on
```

## How it works

1. `AddDependencyForProperty` stores your entry in the class's injection descriptor, in `reflect-metadata`, when the class is defined.
2. On resolve, the container collects the entries of the class and its base classes and calls each `resolveFunc(data, container)` with the resolving container.
3. The return value is assigned to the property right after the constructor. A returned promise makes the whole resolve async.
4. `container.extractDescriptor(CheckoutPage)` returns the merged entries, handy for checking a decorator in a test.

See [Custom injection decorators](../11-custom-injection-decorators.md) for every `IToInject` field.

## Variations

- **Name a lifetime.** `AddDependency` edits the class descriptor; set `descriptor.resolver` to a `ResolveType`:

  ```ts sample
  import { AddDependency, DI, IInjectDescriptor, ResolveType } from '@spinajs/di';

  /** A new instance on every resolve; reads better than NewInstance in request handlers. */
  function PerRequest() {
    return AddDependency((descriptor: IInjectDescriptor<unknown>) => {
      descriptor.resolver = ResolveType.NewInstance;
    });
  }

  @PerRequest()
  class RequestContext {
    public readonly StartedAt = process.hrtime.bigint();
  }

  console.log(DI.resolve(RequestContext) === DI.resolve(RequestContext));
  // false
  ```

- **Pick a registration by name.** Set `serviceFunc` instead of `resolveFunc` to return `{ service: 'ClassName' }`; the container resolves that class among the registrations of `inject`. See [Selecting a service by name](../11-custom-injection-decorators.md#selecting-a-service-by-name-servicefunc).
- **Turn a list into a map.** With `inject: Array.ofType(T)` and a `mapFunc`, the property gets a `Map` keyed by `mapFunc(item)`.

## Pitfalls

- **Throwing in `resolveFunc`.** A synchronous throw makes `resolve()` throw synchronously, which a caller that chains `.catch()` misses. Return `Promise.reject(err)`.
- **Resolving through `DI` inside `resolveFunc`** reads the root and ignores the child's overrides. Use the `container` argument.
- **A singleton owner keeps its first values.** `resolveFunc` runs once per built instance. Without `@NewInstance()`, a `CheckoutPage` the root built first is reused by every child that registers nothing for it, with the root's flags.
- **Duplicate entries.** When a decorator can run twice for one property, check `descriptor.inject.some((i) => i.autoinjectKey === propertyKey)` before pushing, as `@Config` does.
- **Expensive work in `data`.** Keep `data` a plain value (a flag name, a path) and do the work in `resolveFunc`, so `extractDescriptor()` output stays readable.

## See also

- [Custom injection decorators](../11-custom-injection-decorators.md)
- [Injection decorators](../03-injection-decorators.md)
- [Descriptor inheritance](../14-descriptor-inheritance.md): decorator metadata that follows inheritance
- [Injecting config values](../../configuration/07-injecting-config-values.md): `@Config`, a decorator built on these functions
