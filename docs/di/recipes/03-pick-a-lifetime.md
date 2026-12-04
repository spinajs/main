# Pick the right lifetime for a service

A lifetime decides whether a resolve reuses an instance or builds a new one. Most services are singletons, which is the default. This recipe shows the three other choices you need in practice: a new object per use, one object per scope, and one object per set of constructor arguments.

## When to use

- A class keeps per-use state (a report builder, a query context) and must not be shared: `@NewInstance()`.
- A class takes constructor arguments, and equal arguments should share one instance (one connection per database, one rate limiter per bucket): `@PerInstanceCheck()`.
- State belongs to one scope, eg. one cache per tenant container: `@PerChildInstance()`.

## What you need

- Packages: `@spinajs/di`

## Steps

1. Leave stateless services undecorated, or mark them `@Singleton()` to document the intent. One instance is built and shared.
2. Mark per-use classes `@NewInstance()`. Pass per-call arguments as the `options` array of `resolve()`; they are appended after the injected constructor arguments.
3. For one instance per argument set, mark the class `@PerInstanceCheck()` and implement `IInstanceCheck`: `__checkInstance__(options)` returns `true` when this instance was built with those options.

```ts sample
import { DI, IInstanceCheck, Inject, NewInstance, PerInstanceCheck, Singleton } from '@spinajs/di';

@Singleton()
class QueryLog {
  public readonly Lines: string[] = [];
}

@PerInstanceCheck()
@Inject(QueryLog)
class DbConnection implements IInstanceCheck {
  constructor(protected readonly log: QueryLog, public readonly Database: string) {}

  public __checkInstance__(creationOptions: unknown[]): boolean {
    return this.Database === creationOptions[0];
  }

  public query(sql: string) {
    this.log.Lines.push(`${this.Database}: ${sql}`);
  }
}

@NewInstance()
class ReportBuilder {
  protected readonly rows: string[] = [];

  constructor(public readonly Title: string) {}

  public add(row: string) {
    this.rows.push(row);
    return this;
  }

  public build() {
    return [this.Title, ...this.rows].join('\n');
  }
}

const sales = DI.resolve(DbConnection, ['sales']);
const salesAgain = DI.resolve(DbConnection, ['sales']);
const audit = DI.resolve(DbConnection, ['audit']);
sales.query('SELECT 1');
audit.query('SELECT 2');

const monthly = DI.resolve(ReportBuilder, ['Monthly sales']).add('March: 120');
const weekly = DI.resolve(ReportBuilder, ['Weekly sales']);

console.log(sales === salesAgain, sales === audit);
console.log(DI.resolve(QueryLog).Lines);
console.log(monthly.build(), '|', weekly.build());
// true false
// [ 'sales: SELECT 1', 'audit: SELECT 2' ]
// Monthly sales
// March: 120 | Weekly sales
```

## How it works

| Decorator | Instances | Cached |
| --- | --- | --- |
| none, `@Singleton()`, `@PerInstance()` | One per owning container | Yes |
| `@NewInstance()` | One per resolve and per injection | No |
| `@PerChildInstance()` | One per container that resolves it | Yes, in that container |
| `@PerInstanceCheck()` | One per option set accepted by `__checkInstance__` | Yes, all of them |

For a `@PerInstanceCheck()` class the container asks every cached instance `__checkInstance__(options)` and returns the first that answers `true`; when none does, it builds a new one and caches it next to the others. See [Lifetimes](../04-lifetimes.md).

## Variations

- **One instance per tenant.** `@PerChildInstance()` gives every child container its own instance while the root keeps one too; see [Scope services per tenant](05-scope-per-tenant.md).
- **Injected per-use objects.** A `@NewInstance()` class injected with `@Autoinject()` is built fresh for every object that injects it.
- **A lifetime under your own name.** `AddDependency` sets the lifetime from a decorator you name, eg. `@PerRequest()`; see [Write your own injection decorator](08-custom-injection-decorator.md#variations).

## Pitfalls

- **Options on a singleton.** A singleton keeps the options of whoever resolved it first; later options are ignored. A class that takes per-call arguments needs `@NewInstance()` or `@PerInstanceCheck()`.
- **A `@PerInstanceCheck()` class without `__checkInstance__`** throws `ResolveException` on the second resolve.
- **`__checkInstance__` must accept `undefined`.** A direct `DI.resolve(Class)` passes `undefined`, an injection passes `[undefined]`. Compare the same values, with the same defaults, that the constructor used.
- **`@NewInstance()` objects are never disposed** by the container, and `DI.get()` never returns them. Release their resources yourself.
- **A subclass inherits its base's lifetime.** Put a lifetime decorator on the subclass to change it.

## See also

- [Lifetimes](../04-lifetimes.md)
- [Resolving services](../02-resolving-services.md#constructor-options): constructor options
- [Initialize and shut down services](04-initialize-and-shut-down.md)
