# @spinajs/hooks

For editing this package. Behaviour and API: [docs/hooks/README.md](../../docs/hooks/README.md). Fourteen packages run
their actions through it, sign-in, authorization changes and uploads included. A mistake here lets a refused action run,
or stops one that must always run.

## Test

From `packages/hooks`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/runner.test.ts --grep "<name>" --bail`.

## Invariants

- **`DefaultHooks.resolve()` does not resolve hooks through DI.** A hook may inject a service that injects `Hooks`,
  which would be a cycle. It reads `actions`, `order` and the phases from a probe made with `new`; the DI instance is
  made on the first run that matches.
- **Without a matching hook `run()` returns `impl(input)`** with the caller's own object, and builds no context.
- **Only keys in `RunOptions.mutable` pass from a hook.** `settleInput` rebuilds the input after every `before` hook, so
  a later guard never sees a fixed key that an earlier hook changed.
- **Only `ctx.refuse()` refuses.** An `ActionRefused` counts when it is in the run's `refusals` set. One from a nested
  action is a hook failure, or the caller would answer with the code of another action.
- **`refusable: false` always reaches `impl`**: after a refusal, a failed or slow hook, a broken input, past `maxDepth`.
- **Hooks get copies, `impl` gets the caller's own values** under every key that is not mutable. `deepCopy` of util
  copies plain data all the way down and passes class instances as they are: the `identity` of a principal is the `User` model.
- **`onRefused` answers only this run's own refusal**, never an error of `impl`, or a nested refusal would be recorded twice.
- **`after` and `failed` hooks never change the outcome**: their errors are logged only, and each `after` hook gets a
  frozen copy of its own of the output.
- **`logFailure` logs class names, never the error message or the input**: they can hold a password.

## Where a change reaches further

- **`REFUSAL_CODE` allows 59 characters** because `authz` stores `hook:<code>` in a 64-character audit column.
- **`ActionRefused` and `ActionHookFailed`** are mapped to answers in `packages/authn/src/hooks.ts`,
  `packages/authz/src/host/service.ts`, `packages/upload/src/http/`,
  `packages/users-http/src/services/action-refusal.ts` and `AuthnRegistrationController` of `authn-http`.
- **Pattern rules (`match.ts`) are copied** in `ScriptedActionHook` of `packages/authn-testing/src/fakes/flow-hooks.ts`.
- **The schema uses `propertyNames`, not `additionalProperties: false`**, which would drop a misspelled key silently.
