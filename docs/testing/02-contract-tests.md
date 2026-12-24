# Contract tests

`createTestApp({ contractTesting })` checks every JSON response of the app against the schemas the compiler derived from your handlers' return types. A handler that returns a body its declared type does not describe fails the test that called it.

```ts
const app = await createTestApp({
  configuration: AppConfiguration,
  contractTesting: { manifest: 'app.manifest.json', mode: 'throw' },
  resolve: [Controllers],
});
```

| Option | Meaning |
| --- | --- |
| `manifest` | A `Manifest` or the path of one. Default, per app container: the manifest the app registered (its configuration source, or `withManifest`), else the file of its effective `system.manifest.path`, else `app.manifest.json` in the working directory. It is read when the app's configuration has resolved, so a missing file fails the boot. |
| `mode` | `throw` (default): a body that breaks its schema answers 500. `log`: the response is sent and the violation recorded. |

## What is checked

Every reply the [reply pipeline](../http/14-route-middlewares.md#how-it-works) sends is checked once, after the last `onAfter`: the action's, an `@OnError` answer, the error map's, the answer of a route or server `onBefore`, a reply an `onAround` sends itself with `sendReply()`, an `@Idempotent` replay and the 404 of a request no route matched.

- A JSON body against the schema its route declares for the status: `returnType.schema` for 2xx, the `doc.responses` entry of that status otherwise. The body goes through a JSON round trip first, so a `Date` is compared as the string the client receives. A body that cannot be serialized (a cycle, a `BigInt`) is recorded as a violation.
- A problem document (`application/problem+json`) against `PROBLEM_DETAILS_SCHEMA`, on any route, on 404s no route answers and on server `onBefore` answers. A broken problem is recorded, never turned into another response.
- A server middleware's answer sent after a route matched (a server `onAround` answering with `sendReply()` while the action runs) is held to that route's schema, like the route's own answers; a problem document is held to the problem schema only. The one exception is the 504 of a [request deadline](../http/29-request-deadlines.md) (`http.deadline` or `@Deadline`): it is sent in place of the route's reply and answers for the server, so it is never held to the route's schema, also when the route documents a 504 of its own.
- The error map's reply and the global error answer (`ErrorHandlerMiddleware.reply`) are not the route's own answers: they are checked as problem documents only, never against the route's schema. An `@OnError` answer is the route's, so it is.
- A replay sends the stored bytes, which were checked when they were first sent. A replay whose body an `onAfter` changed is serialised again and checked.
- Nothing else. Only `res.json` is observed, so files, streams, `sendFile`, HTML, empty bodies (204, redirects), routes or controllers the manifest does not know, and routes or statuses without a derived schema are not checked. A clean run means every JSON body that had a schema matched it, not that every response was verified.

Schemas reach Ajv without their `x-*` keys. An `x-explicit: 'partial'` entry is documentation only (the runtime `@Schema` validates), so it accepts anything. A model from a dependency derives to an open object and accepts any object.

## Failing the test

Violations are logged at `error` and collected in `app.contractViolations`. `dispose()` rejects when the list is not empty, naming each route, status and Ajv error; `disposeTestApps()` rethrows it.

## Harnesses that do not use createTestApp

```ts
const contract = await installContractTesting({ manifest: await manifestOfFragments([fragmentFile]) });
contract.register(DI.RootContainer); // before the app resolves anything; the check reads the container that serves the request
contract.enable(configuration); // after Configuration resolved
// ... run requests ...
contract.unregister(); // removes the validator and the log again
contract.assertClean(); // after the app stopped; `finishContractTesting(teardown, contract)` does all three even when teardown throws
```

`contract.checkedRoutes` is the number of routes that have a response schema; assert it in a suite so a compiler regression that drops schemas cannot pass vacuously.

`manifestOfFragments` merges built `lib/manifest.fragment.json` files, for packages that have no `app.manifest.json`.

| Export | Meaning |
| --- | --- |
| `installContractTesting(options)` | Takes `true` or `ContractTestingOptions` and resolves with a `ContractTestingHandle`. A `manifest` path is read at once |
| `ContractTestingHandle` | `register(container)`, `enable(configuration)`, `unregister()`, `assertClean()`, `checkedRoutes`, `violations` |
| `finishContractTesting(teardown, handle)` | Runs `teardown`, then `unregister()` and `assertClean()`. When both fail, the error holds both messages |
| `ContractViolationLog` | `list`, `count`, `record(violation)`, `describe()`. A `ContractViolation` has `controller`, `handler`, `kind` (`response` or `problem`), `status` and `errors` |
| `manifestContractValidator(manifest)` | A `ContractValidator` for one manifest: `checkResponse(route, body, status?)` and `checkSchema(schema, body)`, each `null` for a match or the Ajv errors. Needs no app: `route` is a `ContractRoute`, `{ controller, handler }` |
| `manifestOfFragments(files)` | One `Manifest` from fragment files. The first file is the app |
| `stripExtensions(schema)` | A copy of a schema without its `x-*` keywords, for an Ajv instance of your own |
| `CONTRACT_VALIDATOR_KEY`, `CONTRACT_VIOLATIONS_KEY` | The container keys `@spinajs/http` reads the validator and the log from |

## Related

- [Response contracts](../http/31-response-contracts.md): the `http.contractTesting` setting on the server side
- [Check every JSON response against its declared type](recipes/04-check-response-contracts.md)
