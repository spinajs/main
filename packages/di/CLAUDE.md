# @spinajs/di

For editing this package. Behaviour and API, with the reasons: [docs/di/README.md](../../docs/di/README.md), one page
per feature. Read the page of the feature you change first.

About 130 packages depend on this one, so a changed default or resolve order is a breaking change for all of them.

## Test

From `packages/di`, one file or one test:
`npx ts-mocha -p tsconfig.json test/<file>.test.ts --grep "<name>" --bail`. Suite: `npm test`.

- The run type-checks `src/`. A type error in a file you did not touch means an old install or an old `lib/` of
  `util` or `exceptions`: reinstall or rebuild them.
- Test files of one run share the root container, and two different classes of one name under one key throw
  `BindException`. Declare `@Injectable` classes inside the test and call `DI.clearCache()` and `DI.clearRegistry()`
  in `afterEach`, or use a `new Container()`.

## Invariants

- **Keys are names.** Registry, cache and events key by `getTypeName()`, never by class identity or `type.name`
  (anonymous classes get a generated name).
- **Two copies of this package can be loaded in one process.** Recognise lists and tokens with `isTypedArray`,
  `isChainArray`, `isContextual` and `isToken`; `instanceof` fails for the other copy's objects.
- **Sync stays sync.** `resolve()` returns a promise only when an async service or dependency is involved. Resolve
  several things with `resolveEach`, so that a throw leaves no unhandled rejection behind.
- **Late writes check `epoch`.** `restore()` can run while a service is being created. Code in `container-cache.ts`
  that writes to the cache after an async step compares `epoch` first.
- **Lists keep registration order.** Add an element to an `Array.ofType` collection through `addToCollection` with its
  slot; elements already in it are never moved.
- **Dispose runs in reverse resolution order**, children first.
- **`design:type` can be missing** (esbuild, tsx, manifest builds). A decorator that reads it handles `undefined` the
  way `@Autoinject` does, with `notePendingProperty`.

## Where a change reaches further

- **The compiler reads this package's decorators and `register()` chains by name.** A new or renamed decorator,
  lifetime or `IBind` method also needs `packages/compiler/src/extractors/injections.ts`, `services.ts` or
  `register-chain.ts`; otherwise the manifest silently misses it.
- **`src/index.ts` re-exports most files with `export *`**, so an `export` there is public API. Internal helpers go in a
  file it does not re-export, or are left out by name as for `property-type.ts`.
- **Imports:** only `@spinajs/exceptions` and `@spinajs/util`. `@spinajs/log` depends on this package, so report through
  `console.warn` or `process.emitWarning`.
- **Import cycles:** `container`, `root`, `decorators` and `binder` already form one. A constant that both sides need goes
  in a leaf module, as in `descriptor-key.ts`.
