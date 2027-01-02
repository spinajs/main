---
name: using-di
description: Use when a package needs a replaceable service, plugin list, choice by name, instance per scope, startup or shutdown work, or before writing a registry, factory map, module-level state or a function that calls DI.get().
---

# Using @spinajs/di in another package

For editing `packages/di` itself, read `packages/di/CLAUDE.md` instead.

1. Look for a contract that already does the job: `graphify query "<what it does>"`. Implement or inject that one. Before
   you add public API, check that no lifetime, `dispose()` or function of `@spinajs/configuration` does it already.
2. Otherwise pick the row that fits the need and read that page before writing code.
3. Follow the rules below.

| Need | Mechanism | Page in `docs/di/` |
| --- | --- | --- |
| An app can swap or extend my service | Abstract class as the key, default with `@Injectable(Contract)` | `recipes/01-replace-a-service.md` |
| The contract is an interface | `token<T>()`; `@Autoinject` does not accept a token | `16-typed-tokens.md` |
| Other packages add handlers, checks, formats | `@Injectable(Contract)`, inject the list or a `Map` | `recipes/02-plugin-point.md` |
| Code picks one implementation by name | `getRegisteredNames`, `resolveNamed` | `recipes/06-choose-by-name.md` |
| A config key picks the implementation | `@AutoinjectNamedService` | `docs/configuration/08-config-selected-services.md` |
| New object per use, or one per set of arguments | `@NewInstance`, `@PerInstanceCheck` | `recipes/03-pick-a-lifetime.md` |
| Open and release a resource, run code at startup | `AsyncService`, `dispose()`, `Bootstrapper` | `recipes/04-initialize-and-shut-down.md` |
| A value kept in memory that another process can change | A cache, or `MessageBus` | skill `using-cache` |
| Own services or instances per scope | Child container, `@PerChildInstance` | `recipes/05-scope-per-tenant.md` |
| An app can observe, change or refuse my operation | `Hooks.run()` around it; the app writes an `ActionHook` | `docs/hooks/02-declaring-actions.md` |
| A property needs a computed value | Own injection decorator | `recipes/08-custom-injection-decorator.md` |
| Fakes in a test | `DI.child({ isolateSingletons: true })` | `recipes/07-replace-dependencies-in-tests.md` |

Data of the current tenant comes from the tenant scope of `@spinajs/tenancy` (`docs/tenancy/01-tenant-scope.md`), not from
a container per tenant.

## Rules

- A service is a singleton unless decorated otherwise. State goes on the instance, not in the module: a module-level
  counter, cache or `Map`, or an exported `new X()`, is a missing service. Fixed values may be a `const`.
- Code that needs the container, configuration, a log or another service is a method of a service and gets them by
  injection, not a loose function that calls `DI.get()` or takes the container. No `...Deps` object in the constructor
  and no fallback such as `deps.clock ?? this.Clock`. A loose function is pure and small; a helper of one class is a
  private method.
- One exception: a value of the running call, such as the current principal, is read by a function that looks up the shared
  `AsyncLocalStorage` each time. A service that keeps the storage can hold another one than the caller, and then answers
  "nobody" without an error.
- The default lifetime keeps the first instance and ignores the arguments of later resolves. A class resolved with
  arguments needs `@NewInstance()` or `@PerInstanceCheck()`.
- A registered singleton is built in the container that registered it, usually the root, with the dependencies found
  there. Only a service that must follow a replacement in a child container, such as one that keeps a store of that
  container, is `@PerChildInstance()`, and so is every registered service that injects it: a singleton of the root still
  holds the instance of the root.
- Keys are class names, so an injectable class needs a name that is unique across all packages: `BillingClock`, not
  `Clock`. This also holds for the parts of a service that you split.
- Inject the contract, not the default implementation. Otherwise a replacement does not reach your code.
- Inside a service, use `@Autoinject`, `@LazyInject` or the injected `Container`. `DI.resolve()` always reads the root
  container and misses the overrides of a child.
- `@Autoinject(X, { optional: true })` gives `undefined` when nothing registers `X`. A lifetime decorator such as
  `@PerChildInstance()` does not register a class: add `@Injectable()`, or leave out `optional` and DI builds the class.
- An optional service that does not arrive switches a feature off without an error, so one test resolves the owner from
  DI and proves that it arrives. When the injection becomes required, remove `?.`, `| undefined` and `optional` in the
  same change.
- A dependency that cannot be built, for example because of a wrong setting, fails with `@Autoinject` when the owner is
  built, and with `@LazyInject` at the first use. Say in the PR body when a change moves that moment.
- Do not look up a method of a service by a string name. It belongs to the contract: after a rename the feature is off,
  without an error.
- `@Injectable` registers when its module is imported, always in the root container. Export the class from the package's
  `index.ts`, or it is never registered.
- A class with an async dependency also resolves to a promise. `await` it, whatever its type says.
- Copy an `Array.ofType` list before sorting it: all consumers share one array. It leaves out factories and
  `@NewInstance` classes; `Array.chainOf` includes them.
