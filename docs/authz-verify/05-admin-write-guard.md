# The admin-write guard

`AssertionWriteGuard` of `@spinajs/authz-orm` checks admin batches against the app's assertions before they are applied. It is the runtime twin of `spinajs authz:verify`. CI checks the policy a deployment ships, and the guard checks the policy an admin changes while the app runs. It is a [`PolicyWriteGuard`](../authz/10-authz-admin.md#policy-write-guards), registered when `@spinajs/authz-orm` is imported. It does nothing until `authz.verify.guardAdminWrites` is on.

```js
// config
authz: {
  verify: { guardAdminWrites: true, assertions: 'authz.assertions.js' },
}
```

```js
// authz.assertions.js
import { defineAssertions } from '@spinajs/authz-verify';

export default defineAssertions(({ never }) => [never({ holder: 'public', permission: 'file:read' })]);
```

`@spinajs/authz-verify` is an optional peer of `@spinajs/authz-orm`. It must be installed where admin writes run while the flag is on, and `z3-solver` too when policies carry conditions.

## What it guards

The guard judges admin batches whose commands a model applies to its policy IR:

- ABAC `policy.put` and `policy.delete`.
- `scope.forget`, for the ABAC policies stored at the forgotten node.

Everything else passes, with a note where the batch changes policy the IR cannot show:

| Command | What the guard does |
| --- | --- |
| RBAC `rule.put`, `rule.delete` | Passes with `not checked: rule writes`. Rules are opaque terms in the IR, so nothing can say what they change. |
| `scope.forget`, for the RBAC rules at the node | Passes with `not checked: rules at the forgotten node`. |
| A `policy.put` that changes only a policy's `scope` or `expiresAt` | Passes with `not checked: policy scope and expiry`. Both are opaque in the IR, so a wider scope looks like no change. |
| Assignments, links, set members, tuples, scope attributes | Data, not policy. Assertions already hold for every data a principal could have, so the guard does not read these. |

## Configuration

The settings are read from the root configuration. One setting and one assertions file serve every domain of the process.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `authz.verify.guardAdminWrites` | boolean | `false` | Judge admin batches that change policy against the assertions. 5.0: `true` when an assertions file exists. |
| `authz.verify.assertions` | string | `'authz.assertions.js'` | Module path, relative to `process.cwd()`, whose default export is `defineAssertions(...)`. A missing file or a wrong export is an `AuthzConfigError`, not a pass. |
| `authz.verify.onUndecided` | `'reject'` or `'allow'` | `'reject'` | `reject` refuses a write after which an assertion that was decided is not. `allow` only says so in the notes. |
| `authz.verify.bound` | integer, at least 2 | `3` | `k` of the bounded engine. |
| `authz.verify.timeoutMs` | integer, at least 1 | `10000` | Time limit of one verdict. A verdict that takes longer is not decided. |

## How it works

The guard runs after the permission checks and before the transaction, once per batch.

1. **Flag off.** It answers "not judged" and reads nothing.
2. **Probe.** It compiles the policy once in memory with the batch as `IRCompileContext.pending`. If no model applied a command, the batch writes no policy the IR shows. The guard answers "not judged", with the notes the models gave. An assignment or tuple write costs this one compile.
3. **Pin.** It calls `pin()`, then compiles the policy as the stores hold it now (`stored: 'include'`) and as if the batch had committed.
4. **No change.** Two equal canonical IRs need no verdict. The answer is still "judged": "changes nothing" was read at the pinned version, so the batch commits only on that version.
5. **Verdict.** It loads the assertions and calls `judgePolicyChange(before, after, assertions, { k, onUndecided, timeoutMs })`.

The guard does not skip `SYSTEM`. A seeding job that writes a policy is judged like an admin. To get around the guard, turn the flag off.

## What a caller gets

A refusal fails the batch at the first command a model applied. `execute()` and the HTTP batch route of `@spinajs/authz-http-admin` (HTTP 400) return it as the failed result:

```json
{
  "ok": false,
  "kind": "policy.put",
  "error": {
    "code": "AZV001",
    "message": "never(public, file:read) violated: principal user:u1 gets file:read allow on file:f1",
    "detail": { "assertion": "never(public, file:read)", "counterexample": { "principal": { "type": "user", "id": "u1" } } }
  }
}
```

| Code | When |
| --- | --- |
| `AZV001` | The write breaks an assertion that held before it. `detail.counterexample` is the scenario. |
| `AZV005` | After the write, an assertion names a holder the policy does not have. A misspelt holder would otherwise switch its assertion off. |
| `AZV003`, `AZV090` | Under `onUndecided: 'reject'`: an assertion that was decided before the write is not decided after it (`AZV090` when `z3-solver` is missing). It also covers verdicts that ran out of time: "ran out of time after this write", or "whether it was decided before it could not be told". To get past it, raise `timeoutMs` or set `onUndecided: 'allow'`. |
| `conflict` (HTTP 409) | Another batch committed while this one was judged. This also happens to a batch that writes a policy back unchanged. Send the batch again. |

In practice a policy with a `when` needs `z3-solver`. A policy with a null test, a `scope` or an `expiresAt` is not decided with or without it ([What the bounded engine does not decide](README.md#what-the-bounded-engine-does-not-decide)). Under `onUndecided: 'reject'`, a `policy.put` of such a policy on a permission an assertion names is refused with `AZV003` as long as the assertion was decided before the write. An app that writes such policies sets `onUndecided: 'allow'` and reads the notes.

A write that removes the last policy permitting a permission an assertion names leaves that permission unbound (`AZV006`). Under `'reject'` it is refused with `AZV003` if the assertion was decided before it, although the write only narrows access. Set `onUndecided: 'allow'` for such writes. An assertion on a permission no policy permits yet stays "not decided before or after this write".

An ok result carries `notes` (strings) for what the guard let through without a full answer:

- `not checked: <what>`: policy the IR does not show (see above).
- `already violated before this write: <assertion>`.
- `not decided before or after this write: <assertion>`.
- `not decided after this write (authz.verify.onUndecided is 'allow'): <assertion>`.

The typed sugar methods (`putPolicy`, ...) throw the code, message and field only. Read `detail` and `notes` from `execute()`.

## Limits

- **Load and cost.** The assertions module is loaded once per process. While the flag is on, every admin batch costs one in-memory compile, and a batch that changes policy costs two more compiles and the verdicts.
- **Time.**
  - Under `'reject'`, a verdict past `timeoutMs` refuses the batch at the first assertion that runs out of time. That takes at most `2 * timeoutMs`: the verdict after the write and the verdict before it.
  - Under `'allow'`, a batch with `n` assertions that all run out of time takes up to `2 * n * timeoutMs` before it is let through with its notes.
- **One verdict per assertion.** An assertion that is already violated does not catch a later, different violation of itself. `isolated(type)` and a glob `never` cover many permissions, so one known violation lets every later one through with the note "already violated before this write".
- **One solver per process.** A timeout in one batch stops the search of another batch judged at the same moment. That batch fails or runs out of time, so under `'allow'` it can be let through with its notes. Do not judge two batches at the same time.
- **Models without `toIR`.** The verdicts are about the other models only, and the guard does not say so. A model that can permit needs `toIR`.
- **Bounded proofs pass without a note.** An assertion that holds after the write only up to `authz.verify.bound` objects lets the write through, also when it was proven exactly before. The notes do not mention it.
- **No default assertions.** The guard checks only what the assertions file states. `isolated('tenant')`, which `authz:verify` [adds by itself](02-engines-and-verdicts.md#default-assertions), must be written there.
- **ORM deletes.** A node deleted through the ORM (`cleanupDeleted`, which calls `forgetScopesInTx`) takes the policies scoped at it along without passing `AuthzAdmin`, so no guard sees it.
  - Under `DbAuthzAdminBackend` that delete does not bump the domain version, so a batch judged at the same moment is not failed with `conflict`.
  - The deleted policies were opaque terms in the IR, so an assertion over their permission was not decided while they existed. Such a delete can leave it violated without a refusal. The same change through `scope.forget` is judged.
  - Verifying the live policy (`authz:compile --live`, then `authz:verify`) shows it.
- **Memory backend.** With `MemoryAuthzAdminBackend`, the version check does not cover a batch that rolled back while this one was read ([Policy write guards](../authz/10-authz-admin.md#policy-write-guards)).
