# Tools over a manifest

Functions for people who write a tool on top of the manifest: a build step, a document or client generator, a check. They apply the same rules as the compiler, the HTTP router and `spinajs`, so your tool cannot disagree with them. To load a manifest first, see [Reading a manifest](02-reading-a-manifest.md).

## Merge and hash

| Function | What it does |
| --- | --- |
| `mergeFragments(app, deps, meta)` | Merges the fragment of the app and those of its packages into a `Manifest` and sets its `hash` |
| `hashManifest(manifest)` | The hash of a manifest, as a hex string. Call it again after you change one |
| `canonicalize(value)` | JSON with sorted keys and without `undefined` members. Two values with the same content give the same text, so use it to compare schemas or other parts |

`buildAppManifest` of `@spinajs/compiler` finds the fragments and calls `mergeFragments` for you ([`buildAppManifest`](../compiler/01-build-api.md#build-an-application)). Call it yourself in a test, or in a build tool of your own.

`meta` is a `MergeMeta`. `app` and `packages` are required. The rest is optional and lands in the manifest as given: `generatedAt` (default: now), `buildEnv`, `schemaDerivation`, `globalRouteMiddlewares`, `tenancyDefaults` and `compilerVersion`.

The merge follows these rules:

- Entries of `deps` come first, in the order you pass them, and those of the app last.
- Every entry `id` gets the prefix `<package>:`. The ids of socket contracts stay as declared.
- Two different schemas under one `$id` keep the first, and add the error diagnostic `schema-id-collision`.
- A DI key registered by two packages adds the info diagnostic `duplicate-registration`. The last registration wins at run time.
- `scanFiles` are taken from the app only.
- `authz` counters are added up. `ir` and `policyHash` are not merged; `spinajs build` sets them.

The result is not checked against the JSON Schema. Call `validateManifest` when you write it to a file.

## Route paths

A route has its path in `fullPath` already. Use these functions when you compute a path from other data, or apply the global prefix:

| Function | Result |
| --- | --- |
| `controllerMountPath(basePath, className)` | The base path, or the class name in lower case without one |
| `configuredMountPath(value)` | A base path read from configuration, without outer slashes |
| `routeFullPath(basePath, path, handler)` | `/<base>/<path>`. Without a `path` it is `/<base>/<handler>`; for the path `/` it is `/<base>` |
| `withRoutePrefix(prefix, path)` | The path under `http.controllers.route.prefix`. An empty prefix changes nothing |
| `servedPath(registered)` | The path that answers: trailing slashes are removed. Apply it last |

```ts
import { servedPath, withRoutePrefix } from '@spinajs/manifest';

const url = servedPath(withRoutePrefix('api/v1', route.fullPath)); // '/api/v1/orders/:id'
```

Parts are joined as written. `@Get('/x')` under the base `users` is served at `/users//x`.

`routeKey(route)` gives the id of a route, such as `GET /orders/:id`: its key in a manifest diff and its `id` in the `entryPoints` of `authz` and `tenancy`.

`controllerKey(controller)` gives the name a generated client uses for a controller: `OrderItemsController` becomes `orderItems`.

## Which files a scan matches

| Export | Meaning |
| --- | --- |
| `SCAN_GLOB` | The pattern for controllers, socket controllers, schedules, commands and workflows: `.ts` and `.js`, without `.d.ts` |
| `matchesScanGlob(file)` | The same rule as a test on a file name |
| `migrationScanGlobs(env)` | The patterns for migrations: files without a dot in their name, and files tagged with `env` |
| `matchesMigrationGlob(file, env?)` | The same rule as a test. Without `env` it tells whether some environment can match the file |

Pass `env` as it comes from `normalizeEnvironment()` of `@spinajs/configuration-common`: `prod`, not `production`.

## Open entry points

`isOpenAccess(groups)` tells whether an entry point of `authz.entryPoints` lets everyone in. It is open when it has no policy group, or when one group holds only `Public` or `AllowAnonymous`. Groups are alternatives, so one open group is enough.

It reads the declaration only. A guard that lets anonymous callers reach its check (`allowAnonymous: true` on `@Access`) is not open: the check still decides.

## Socket contracts

`checkSocketContract(manifest, controller, contract)` compares the handlers of a socket controller with the contract it is bound to. `spinajs doctor` and the boot of `@spinajs/http-socket` run it. It returns `SocketContractIssue[]`, each with a `code` (`SocketContractCode`), the `subject` (command or event) and a `message`:

| Code | `SOCKET_CONTRACT_CODES` | Meaning |
| --- | --- | --- |
| `SOCK001` | `handler-missing` | The contract declares a command or client event without a handler |
| `SOCK002` | `payload-mismatch` | The handler refuses a payload the contract allows |
| `SOCK003` | `result-mismatch` | The handler returns something the contract does not promise |

`contractOfController(manifest, controller)` finds the contract of a controller. It returns `undefined` when the controller names none, or names one that the manifest does not list.

`socketFullName(prefix, name)` gives the name a command or client event has on the wire: `socketFullName('chat', 'send')` is `chat.send`. A `SocketControllerEntry` holds the short names and the `prefix`; the names in a `SocketContractEntry` are full already.

`authoritativeSchema(manifest, ref)` returns the schema id of a `TypeRef` when you may enforce it. It returns `undefined` when there is no schema, or when the schema is marked `x-explicit: 'partial'`, which means that the build could not read all of it. The contract check skips such types.

## Tenancy of entry points

| Export | Meaning |
| --- | --- |
| `entryTenancies(manifest)` | Every entry point with its tenancy, also for a manifest without a `tenancy` section |
| `defaultEntryPoints(owner)` | The entry points of an `authz` section, as ones that declare nothing |
| `undeclaredTenancy(kind, globalMount)` | The tenancy of an entry point that declares nothing |
| `mountsTenantMiddleware(globals)`, `mountsTenantMiddlewareWithOptions(globals)` | Whether `TENANT_MIDDLEWARE` is mounted on every route, without or with options |
| `DECLARED_ENTRY_TENANCY` | The tenancy each declaration gives |

[Tenancy facts](07-recorded-facts.md#tenancy-facts) explains the values. Most tools need `entryTenancies` only.

## Compare two manifests

`diffManifest(base, head, options?)` is what `spinajs manifest:diff` prints. [Manifest diff and CI](diff-and-ci.md) lists every rule.

`ManifestDiff`:

| Member | Meaning |
| --- | --- |
| `base`, `head` | The two hashes |
| `changes` | `Change[]`: `section`, `kind` (`ChangeKind`: `added`, `removed` or `changed`), `id`, `breaking`, `widening?` and `detail?` |
| `breaking` | A change is breaking, or a permission row narrows access |
| `widening?` | `true` when access, the protection of personal data or the guard of an AI tool got looser, or when that cannot be ruled out. Absent otherwise |
| `authz?` | The permission rows you passed in |
| `warnings?` | Reasons why a change may not come from the code, such as two compiler versions |

| Function | What it does |
| --- | --- |
| `renderMarkdown(diff)` | The Markdown report |
| `failsOn(diff, level)` | Whether a gate at this level fails. `FAIL_LEVELS` holds the levels, `breaking` and `widening` (`FailLevel`) |

`diffManifest` does not compute who gained which permission. A caller that can, passes the result as `DiffOptions.permissions`, an `AuthzPermissionInput`:

| Member | Meaning |
| --- | --- |
| `rows` | `PermissionChangeRow[]`: `holder`, `permission`, `before` and `after` (an `AccessCell`: `never`, `conditional` or `always`), `widening`, and `code`, `engine`, `bound`, `counterexample` of the verdict |
| `note?` | A sentence printed above the rows |
| `gap?` | An `AuthzGap`, why the rows are not the whole answer: `head-ir-missing`, `base-ir-missing`, `verifier-missing` or `outside-matrix` |

`spinajs manifest:diff` fills it with `@spinajs/authz-verify` ([Comparing two policies](../authz-verify/04-permission-diff.md)).

## Data map

`dataMap(manifest)` returns a `DataMap` of the personal data in the app, and `dataMapMarkdown(map)` renders it. [Data map](07-recorded-facts.md#data-map) describes both.

| Type | Members |
| --- | --- |
| `DataMap` | `subjects` (`model`, `type`), `models`, `manifestHash` |
| `DataMapModel` | `model`, `table`, `erase` (`blank` or `delete`), `columns`, and `connection`, `accessResource`, `tenant`, `retention`, `purpose` when known. `table` is an empty string for a model the manifest does not list |
| `DataMapColumn` | `column`, `category`, and `retention`, `purpose` when known |

## Examples

### Print the public routes under the deployed prefix

```ts sample title="src/checks/public-routes.ts"
import { isOpenAccess, publishedManifest, readManifest, routeKey, servedPath, withRoutePrefix } from '@spinajs/manifest';

const PREFIX = 'api/v1';

async function main(): Promise<void> {
  const manifest = await readManifest('app.manifest.json');
  const entryPoints = manifest.authz?.entryPoints ?? [];
  const open = new Set(entryPoints.filter((e) => e.kind === 'route' && isOpenAccess(e.access)).map((e) => e.id));

  for (const route of publishedManifest(manifest).controllers.flatMap((c) => c.routes)) {
    const method = route.method.toUpperCase();
    if (open.has(routeKey(route))) {
      console.log(`${method} ${servedPath(withRoutePrefix(PREFIX, route.fullPath))}`);
    }
  }
}

void main();
```

The `id` of a route in `authz.entryPoints` is `routeKey(route)`, its method and `fullPath`. Its `access` combines the guards of the class and the method, which `route.policies` alone does not.

### Fail when a socket handler breaks its contract

```ts sample title="src/checks/socket-contracts.ts"
import { checkSocketContract, contractOfController, readManifest } from '@spinajs/manifest';

async function main(): Promise<void> {
  const manifest = await readManifest('app.manifest.json');

  const issues = manifest.socketControllers.flatMap((controller) => {
    const contract = contractOfController(manifest, controller);
    return contract ? checkSocketContract(manifest, controller, contract) : [];
  });

  for (const issue of issues) {
    console.error(`${issue.code} ${issue.message}`);
  }
  process.exitCode = issues.length > 0 ? 1 : 0;
}

void main();
```

## Related

- [Manifest format](01-manifest-format.md): the types these functions read.
- [Write your own checks over the manifest](recipes/06-write-your-own-manifest-checks.md): a route rule and a diff gate for CI.
- [`@spinajs/compiler`](../compiler/README.md): builds fragments and the manifest.
