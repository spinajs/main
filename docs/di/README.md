# `@spinajs/di`

The dependency injection container of SpinaJS. It registers classes, factories and values under keys, builds instances with their dependencies, and keeps them for the lifetime you choose. Most SpinaJS packages register their services here, and you replace or extend them here.

## Install

```sh
npm install @spinajs/di
```

The decorators read TypeScript metadata. Set these in `tsconfig.json`:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "useDefineForClassFields": false
  }
}
```

The package imports `reflect-metadata` itself.

## Features

### Basics

| Feature | What it does |
| --- | --- |
| [Registering services](01-registering-services.md) | Put a class, factory or value under a key; replace a service another package ships |
| [Resolving services](02-resolving-services.md) | Get an instance, read one that is already built, ask for one that may be missing |
| [Injection decorators](03-injection-decorators.md) | Fill constructor arguments and properties, or resolve a property when it is read |
| [Lifetimes](04-lifetimes.md) | Share one instance, or build one per resolve, per container or per set of options |
| [Child containers](05-child-containers.md) | Give a tenant, a connection or a test its own services, and dispose them together |

### Choosing an implementation

| Feature | What it does |
| --- | --- |
| [Multiple implementations](06-multiple-implementations.md) | Build a plugin point: inject every class registered under a base as a list or a map |
| [Named services](07-named-services.md) | Pick one class by its name, from configuration, a request or a command line flag |
| [Factories](08-factories.md) | Build a service with a function: read the container, choose a class, wrap a client |
| [Values and value maps](09-values-and-value-maps.md) | Store ready objects, such as settings or a client, and lookup tables keyed by name |
| [Typed tokens](16-typed-tokens.md) | A string key that carries a type, for an interface, a settings object or a factory result |

### Lifecycle

| Feature | What it does |
| --- | --- |
| [Service lifecycle](10-service-lifecycle.md) | Run code when a service is built, when it is disposed and before the app starts |
| [Container events](12-container-events.md) | React when a service is registered or first resolved, or when a container is disposed |

### Extending

| Feature | What it does |
| --- | --- |
| [Custom injection decorators](11-custom-injection-decorators.md) | Inject a computed value, a service named in configuration, or name your own lifetime |
| [Descriptor inheritance](14-descriptor-inheritance.md) | For decorator authors: subclasses inherit the data your decorators store on a class |
| [Module loading](13-module-loading.md) | Load modules from a bundle or from memory instead of from disk, with your own loader |
| [Utilities and types](15-utilities-and-types.md) | Sort services by dependency; type guards, exceptions and the types behind `resolve()` |
| [Inspecting a container](17-inspecting-a-container.md) | List every registration with its lifetime, what it injects and whether it is built |
| [Recipes](recipes/README.md) | Step-by-step guides, from replacing a service to tenant scopes and test doubles |

## Quick start

Register an implementation under an abstract base class, then resolve the class that depends on it.

```ts sample
import { Autoinject, DI, Injectable } from '@spinajs/di';

abstract class PasswordHasher {
  public abstract hash(password: string): string;
}

@Injectable(PasswordHasher)
class ReversingHasher extends PasswordHasher {
  public hash(password: string): string {
    return password.split('').reverse().join('');
  }
}

class SignupService {
  @Autoinject()
  protected Hasher: PasswordHasher;

  public register(email: string, password: string) {
    return { email, hash: this.Hasher.hash(password) };
  }
}

const signup = DI.resolve(SignupService);
console.log(signup.register('ann@example.com', 'secret'), ReversingHasher.name);
```

## Not in this package

It does not scan directories or import your service files for you: a class is registered when its module is imported and `@Injectable` runs, or when you call `DI.register()`. [`@spinajs/reflection`](../reflection/README.md) loads classes from directories, and [`@spinajs/configuration`](../configuration/README.md) picks a service by a configuration value.

## Without decorator metadata

`emitDecoratorMetadata` is optional when the app runs with a manifest (`spinajs build`, then `system.manifest.mode` `prefer` or `require`): the compiler records the types the metadata would have held. Keep `experimentalDecorators`. See [Building without decorator metadata](../manifest/README.md#building-without-decorator-metadata).

## Related packages

- [`@spinajs/configuration`](../configuration/README.md): `@Config`, `@AutoinjectService` and `resolveNamedService` pick services by configuration, built on [custom injection decorators](11-custom-injection-decorators.md) and [named services](07-named-services.md).
- [`@spinajs/reflection`](../reflection/README.md): `@ResolveFromFiles` and `@ListFromFiles` load classes from directories with `DI.__spinajs_require__` and resolve them through this container.
- [`@spinajs/exceptions`](../exceptions/README.md): `InvalidArgument` and `InvalidOperation`, thrown by the container.
- [`@spinajs/util`](../util/README.md): `isPromise` and `uniqueBy`, used by the container.
