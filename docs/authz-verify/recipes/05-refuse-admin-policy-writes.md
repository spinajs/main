# Refuse admin policy writes that break an assertion

CI checks the policy a deployment ships. Admins can still change ABAC policies at run time through `AuthzAdmin`. Turn on the admin-write guard of `@spinajs/authz-orm`, and every such write is checked against the same assertions file before it commits; a write that breaks one is refused with the counterexample.

## When to use

- Admins or an admin UI write ABAC policies (`policy.put`, `policy.delete`) while the app runs.
- A rule such as "the public never reads files" must survive those writes, not only deployments.
- An admin screen should preview a policy and show why it would be refused.

## What you need

- Packages: `@spinajs/authz-orm`, `@spinajs/authz-abac`, and `@spinajs/authz-verify` installed where admin writes run: it is an optional peer of `@spinajs/authz-orm`, so a production install needs it as a regular dependency. Add `z3-solver` when policies carry conditions.
- The assertions module the CI step uses ([Check what your policy guarantees](01-check-what-your-policy-guarantees.md)), as JavaScript the running app can import.
- Admin writes set up as in [Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md).

## Steps

1. Turn the guard on in the configuration. `AssertionWriteGuard` is registered when `@spinajs/authz-orm` is imported and does nothing until `authz.verify.guardAdminWrites` is `true`.

```js
// config
authz: {
  verify: {
    guardAdminWrites: true,
    assertions: 'authz.assertions.js', // relative to process.cwd()
    onUndecided: 'reject',
    bound: 3,
    timeoutMs: 10000,
  },
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `authz.verify.guardAdminWrites` | `false` | Judge admin batches that change policy. |
| `authz.verify.assertions` | `'authz.assertions.js'` | Module whose default export is `defineAssertions(...)`. A missing file or a wrong export is an `AuthzConfigError`, not a pass. |
| `authz.verify.onUndecided` | `'reject'` | `reject` refuses a write after which an assertion that was decided is not. `allow` lets it through with a note. |
| `authz.verify.bound` | `3` | `k` of the bounded engine, at least 2. |
| `authz.verify.timeoutMs` | `10000` | Time limit of one verdict. |

2. Preview a policy with `dryRun: true`. The batch is validated, checked and guarded, then rolled back. Read the refusal from `execute()`: the sugar methods (`putPolicy`, ...) throw only the code and message, without `detail`.

```ts sample
import { authz } from '@spinajs/authz';
import type { AuthzCommandOf } from '@spinajs/authz';
import '@spinajs/authz-abac';

type AbacPolicy = AuthzCommandOf<'policy.put'>['policy'];

export interface PolicyPreview {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly counterexample?: unknown;
  readonly notes: readonly string[];
}

export async function previewPolicy(policy: AbacPolicy): Promise<PolicyPreview> {
  const [result] = await authz().admin().execute(authz().current(), [{ kind: 'policy.put', policy }], { dryRun: true, reason: 'policy preview' });
  if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message, counterexample: result.error.detail?.counterexample, notes: [] };
  return { ok: true, notes: result.notes ?? [] };
}
```

3. Show the answer. A refused write fails at its command; over HTTP (`@spinajs/authz-http-admin`) it is a 400:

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

| `error.code` | Meaning |
| --- | --- |
| `AZV001` | The write breaks an assertion that held before it. |
| `AZV005` | After the write, an assertion names a holder the policy does not have. |
| `AZV003`, `AZV090` | Under `onUndecided: 'reject'`: an assertion decided before the write is not decided after it, ran out of time, or needs `z3-solver` that is missing. |
| `conflict` (HTTP 409) | Another batch committed while this one was judged. Send it again. |

An ok result may carry `notes`: what the guard let through without a full answer, such as `not checked: rule writes` or `already violated before this write: <assertion>`.

## How it works

1. The guard runs once per batch, after validation, the permission checks and the `authz.admin.command` hooks, before the transaction.
2. It compiles the policy in memory with the batch pending. If no model applied a command (assignments, tuples, links), the batch writes no policy and is not judged.
3. Otherwise it pins the domain's version, compiles the policy as stored and as if the batch had committed, and calls `judgePolicyChange(before, after, assertions, { k, onUndecided, timeoutMs })`.
4. Only what the change breaks refuses the batch. An assertion already violated before the write is a note.

The full flow and limits: [The admin-write guard](../05-admin-write-guard.md), and the `PolicyWriteGuard` contract in [AuthzAdmin](../../authz/10-authz-admin.md#policy-write-guards).

## Variations

- **Let undecided writes through.** A policy with `principalTypes`, `actorTypes`, a null test, a `scope` or an `expiresAt` is not decided by either engine. Under `'reject'` such a write on a permission an assertion names is refused with `AZV003`. Set `onUndecided: 'allow'` and show the notes to the admin.
- **Judge two policies in a script.** `judgePolicyChange` is exported, so a deployment tool can run the same verdict on two IR files: [Review a policy change before you deploy it](04-review-a-policy-change-before-deploying.md#variations).

## Pitfalls

- **Rules are not judged.** RBAC `rule.put` and `rule.delete` pass with `not checked: rule writes`: rules are opaque terms in the IR. A `policy.put` that changes only `scope` or `expiresAt` passes with `not checked: policy scope and expiry`.
- **`SYSTEM` is judged too.** A seeding job that writes a policy goes through the guard like an admin. To get around it, turn the flag off.
- **ORM deletes skip the guard.** Deleting an `@AccessResource` row takes the policies scoped at it along without passing `AuthzAdmin`. Verify the live policy (`authz:compile --live`, then `authz:verify`) to see the result.
- **Each judged batch costs compiles and verdicts.** With the flag on, every admin batch costs one in-memory compile; a batch that changes policy costs two more compiles and one or two verdicts per assertion. Keep the assertions file to the rules that matter at run time.

## See also

- [The admin-write guard](../05-admin-write-guard.md)
- [AuthzAdmin](../../authz/10-authz-admin.md)
- [Policy administration](../../authz-abac/07-policy-administration.md)
- [Read a counterexample](03-read-a-counterexample.md)
