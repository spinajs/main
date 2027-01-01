# Registering services

A registration tells the container which class, factory or value to hand out for a key. Register with `DI.register()` or with the `@Injectable` decorator. This is also how you replace a service another package ships: register your class under the same key.

## How it works

1. `DI.register(implementation)` (root container) or `container.register(implementation)` checks the argument and returns a `Binder`, the `IBind` implementation. A falsy argument (`undefined`, `null`, `0`, `''`) throws `InvalidArgument`.
2. A `Binder` method stores the registration:
   - `as(key)` and `asSelf()` add the implementation to the container's `Registry` under the key's name.
   - `asValue(key)` and `asMapValue(key, hashKey)` store the object as is among the registry's values, apart from the class registrations; see [Values and value maps](09-values-and-value-maps.md).
3. `Registry.register()` throws `InvalidOperation` for anything that is not a class, a function or an object. Under one key it keeps a list: a class already in the list is not added twice and keeps its first position, unless `as(key, { replace: true })` moves it to the end; a different class with the same name as one in the list throws `BindException`, unless its source text is identical (then it is skipped, see below); a factory is always appended.
4. The binder emits `di.registered.<ImplementationName>` and `di.registered.<KeyName>` on the container; see [Container events](12-container-events.md).
5. Nothing is built yet. The first `resolve()` of the key builds the instance; see [Resolving services](02-resolving-services.md).

`@Injectable(key?)` runs at class definition time. It calls `DI.register(target).as(key)` when you pass a key, then `DI.register(target).asSelf()`. It always registers in the root container.

### Keys are names

- A class key is the class name (`Clock` → `'Clock'`). A string key is used as is.
- An anonymous class gets a generated name, `AnonymousClass#<n>`, pinned to that constructor.
- Two different classes with the same name and different source cannot both be registered under one key in one container. Every `@Injectable` class is registered under its own name, so two of them with one name always meet. The second registration throws `BindException` with the key and the place where the two sources differ, eg. two packages that each ship `@Injectable() class SystemClock`. Rename one; to replace a registered class on purpose, give the new class another name and register it as the old one: `DI.register(NewSystemClock).as(SystemClock)`, or register it with `{ replace: true }`.
- Two classes with the same name and **identical source text** are taken for the same class loaded twice (a linked checkout, an install in two places): the second registration is skipped, the key keeps resolving to the first class, and the second class resolves to the first one's instance. The container says so once per name with a process warning, code `SPINAJS_DI_SAME_NAME` (`DI: another class named Invoice is already registered or cached under 'Billing'; …`), also when a class is resolved and gets the cached instance of another class of its name. This covers a real second copy, and also two different classes such as `class Repository extends Base {}` in two packages, whose text is the same even when `Base` is not. A copy whose source differs, eg. another version of the package, counts as a different class and throws.
- A class registered in a child container may have the name of a class registered in its parent: each container keeps its own registry, and no warning is given; see [Child containers](05-child-containers.md).
- Classes that are resolved without being registered are not checked: two of them with the same name still share one cache entry.

### Which registration wins

- A single `resolve(key)` takes the **last** registration under the key.
- It follows registrations through: with `B` registered as `A` and `C` registered as `B`, `resolve(A)` returns a `C`.
- A key with no registration resolves to the class itself. A string key with no registration resolves to `null`.
- A list resolve (`Array.ofType`, `Array.chainOf`) returns every registration; see [Multiple implementations](06-multiple-implementations.md).

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Injectable(as?, options?)` | class | `as`: base class or string key; `options`: those of `as()` below | Registers the class under `as` (when given, with `options`) and under itself, in the root container |

## `IBind` methods

| Method | Effect |
| --- | --- |
| `as(key, options?)` | Registers the implementation under `key` (a class or a string). With `{ replace: true }` a class already in the list under `key` (same name) moves to the end, so the last registration wins. With `{ when: (context) => boolean }` the registration is only in lists resolved for a context it answers true for, see [Registrations for a context](06-multiple-implementations.md#registrations-for-a-context) |
| `asSelf()` | Registers a class under its own name; throws `BindException('cannot register as self non class')` for a factory or a value |
| `asValue(key, override = false)` | Stores the object as is under `key`; see [Values and value maps](09-values-and-value-maps.md) |
| `asMapValue(key, hashKey)` | Adds the object to a `Map` stored under `key`, at `hashKey` |
| `singleInstance()` | Forces the singleton lifetime, also over a `@NewInstance()` decorator (see Important behaviour). Throws `BindException` for a factory or a value |

All methods return the binder, so calls chain: `DI.register(SmtpMailer).as(Mailer).asSelf()`.

## Checking and removing registrations

| Call | Returns or does |
| --- | --- |
| `DI.check(key)` / `container.hasRegistered(key, parent = true)` | `true` when the registry (and, with `parent`, an ancestor's registry) has an entry for `key`. Values from `asValue` are **not** registry entries |
| `DI.hasImplementation(key)` / `container.hasImplementation(key, parent = true)` | `true` when the list under `key` holds something other than `key` itself: an abstract contract registered as itself does not count, a subclass or a factory does |
| `DI.checkType(key, implementation)` / `container.hasRegisteredType(key, implementation, parent?)` | `true` when `implementation` is in the list under `key` |
| `DI.getRegisteredTypes(key)` / `container.getRegisteredTypes(key, parent?)` | The list under `key` from the nearest container that has one, or `null` |
| `DI.unregister(implementation)` / `container.unregister(implementation)` | Removes the implementation from every list in this registry; an emptied list is deleted, so the key falls back to its default |
| `DI.unregister(key, implementation)` / `container.unregister(key, implementation)` | Removes `implementation` itself (by identity, so one of several arrow factories) from the list under `key` only; an emptied list is deleted |
| `DI.uncache(key, parent?)` / `container.uncache(key, parent?)` | Drops what this container caches under `key`, and the values under it. With `parent = true` and nothing found here, the parent does it. A singleton is cached under its **own** class name: `DI.uncache(SystemClock)` makes the next resolve build again, `DI.uncache(Clock)` drops only the `Array.ofType(Clock)` list |
| `DI.clearRegistry()`, `DI.clearCache()`, `DI.clear()` | Empty the root registry (values included), the root cache of resolved instances, or both |

## Services and extension points

The container ships no replaceable services of its own; every key is one you or another package registers. The mechanisms below apply to any of them.

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Any service registered under a base class, eg. `FileHasher` in `@spinajs/fs` | The base class name; lifetime from the implementation's decorators (Singleton by default) | Whatever the owning package registers with `@Injectable(Base)` | Your class | `DI.register(MyImpl).as(Base)` after the package is imported and before the first resolve; or subclass the default and register the subclass |
| A service under a string key | The string; lifetime from the implementation | The package's registration | Your class or factory | `DI.register(MyImpl).as('key')` |
| A service in one scope only | The same key in a child container | The root registration | Your class in the child | `child.register(MyImpl).as(Base)`; see [Child containers](05-child-containers.md) |

### Replacing a registered service

Register your class under the same key. Do it:

- **after** the module that registers the default is imported, because `@Injectable` registers at import time and the last registration wins;
- **before** anything resolves the key. A singleton already built stays in the cache and in every object it was injected into. A later registration only affects later resolves.

To extend instead of replace, subclass the default implementation, override the methods you need, call `super` for the rest, and register the subclass under the same key.

```ts sample
import { DI, Injectable } from '@spinajs/di';

abstract class Clock {
  public abstract now(): Date;
}

@Injectable(Clock)
class SystemClock extends Clock {
  public now(): Date {
    return new Date();
  }
}

// Tests freeze time: the fixed clock is registered last, so it wins.
class FixedClock extends Clock {
  constructor(protected readonly at = new Date('2026-01-01T00:00:00Z')) {
    super();
  }

  public now(): Date {
    return this.at;
  }
}

DI.register(FixedClock).as(Clock);

const clock = DI.resolve(Clock);
console.log(clock.now().toISOString(), DI.getRegisteredTypes(Clock).map((t) => t.name), SystemClock.name);
// 2026-01-01T00:00:00.000Z [ 'SystemClock', 'FixedClock' ]
```

## Important behaviour

- `@Injectable` always registers in the root container, at import time. Import order decides which of two `@Injectable(Base)` classes a single `resolve(Base)` returns.
- `singleInstance()` changes the lifetime of the class itself, not of this one registration: a `@NewInstance()` class becomes a singleton under every key and in every container. A class without lifetime decorators is a singleton anyway.
- Resolving a class that is registered nowhere builds it but records nothing in the registry, also when the resolve fails. After `DI.resolve(Report)`, `DI.check(Report)` is still `false`.
- `unregister(implementation)` matches by name in every list of the registry. It does not touch the cache: an `Array.ofType(Base)` list that was already resolved keeps the removed class's instance until `uncache(Base)`.
- Registration is synchronous and never builds anything. An error in a constructor shows up on the first resolve, not on register.

## Best practices

- Register under an abstract base class, not a concrete one. The base is the contract consumers inject; implementations stay swappable.
- Put overrides of framework services in one place that runs after the packages are imported and before bootstrap, eg. the top of your entry file.
- Use `DI.checkType(Base, MyImpl)` in a startup check when your app depends on one specific implementation being registered.

## Patterns and antipatterns

```ts
// Don't: the override comes after the first resolve; Orders already holds SystemClock
const orders = DI.resolve(Orders);
DI.register(FixedClock).as(Clock);

// Do: register first, then resolve
DI.register(FixedClock).as(Clock);
const orders = DI.resolve(Orders);
```

```ts
// Don't: the second `@Injectable()` throws BindException, two different classes cannot share the name `Repository`
@Injectable() export class Repository { table = 'users'; } // users/repository.ts
@Injectable() export class Repository { table = 'orders'; } // orders/repository.ts
// An empty `class Repository {}` in both files would not throw: identical source is taken for one class

// Do: give every injectable class a unique name
export class UserRepository {}
export class OrderRepository {}
```

## Examples

### Swap the mail transport in a staging build

```ts sample
import { DI, Injectable } from '@spinajs/di';

abstract class MailTransport {
  public abstract send(to: string, subject: string): Promise<string>;
}

@Injectable(MailTransport)
class SmtpTransport extends MailTransport {
  public async send(to: string, subject: string) {
    return `smtp:${to}:${subject}`;
  }
}

// Extends the default instead of replacing its logic: every message goes to one inbox.
class StagingTransport extends SmtpTransport {
  public async send(_to: string, subject: string) {
    return super.send('staging-inbox@example.com', `[staging] ${subject}`);
  }
}

if (process.env.APP_ENV === 'staging') {
  DI.register(StagingTransport).as(MailTransport);
}

async function main() {
  const transport = DI.resolve(MailTransport);
  console.log(await transport.send('ann@example.com', 'Welcome'));
  console.log(DI.checkType(MailTransport, StagingTransport));
}

void main();
```

## Related

- [Resolving services](02-resolving-services.md): what happens when a registration is resolved.
- [Lifetimes](04-lifetimes.md): how long a registered class's instance lives.
- [Child containers](05-child-containers.md): registrations that apply to one scope only.
- [Multiple implementations](06-multiple-implementations.md): every registration under a key, not only the last.
