# Review a policy change before you deploy it

Assertions catch the rules you wrote down. A diff of the policy shows everything else that moved: which roles and relations gained or lost a permission, each gain with the data that proves it. Compare the policy of a pull request with the base branch before it ships.

## When to use

- A pull request edits roles, relations or policies and the reviewer must know who gains access.
- You want a release gate that fails when any holder gains a permission.
- You adopt assertions on an old policy and want to fail only on what a change breaks, not on what was already broken.

## What you need

- Packages: `@spinajs/authz-verify`, `z3-solver` (for cells that only a condition reaches), `@spinajs/authz-orm` for `authz:compile`.
- Two policy IR files: the base (for example `authz.ir.json` of the main branch) and the head, both written by `npx spinajs authz:compile`.

## Steps

1. Get the two IRs.

```bash
git show origin/main:authz.ir.json > base.ir.json
npx spinajs authz:compile -o head.ir.json
```

2. Compare them with `permissionDiff`. Each row is one holder against one permission whose rating changed; a widening row carries the evidence.

```ts sample
import { readFile } from 'node:fs/promises';
import { describeWidening, permissionDiff, releaseSolver } from '@spinajs/authz-verify';
import type { PolicyIR } from '@spinajs/authz-ir';

const readIR = async (path: string): Promise<PolicyIR> => JSON.parse(await readFile(path, 'utf8')) as PolicyIR;

export async function reviewPolicyChange(basePath: string, headPath: string): Promise<string[]> {
  try {
    const { rows, note } = await permissionDiff(await readIR(basePath), await readIR(headPath), { k: 3 });
    const lines = rows.map((row) => `${row.holder} ${row.permission}: ${row.before} -> ${row.after}${row.widening ? ` (${row.code ?? 'AZV003'}) ${describeWidening(row)}` : ''}`);
    return note === undefined ? lines : [note, ...lines];
  } finally {
    await releaseSolver();
  }
}
```

3. Read the rows. For the invoices policy of the first recipe, a change that gives `invoice:delete` to whoever may approve prints:

```text
the rows are the cells whose rating changed; a change that keeps a cell's rating is not listed
group#member invoice:delete: never -> always (AZV010) user:u1 with invoice:i1#parent@project:p1, project:p1#parent@org:o1, org:o1#accountant@group:g1#member, group:g1#member@user:u1 can now invoice:delete invoice:i1
role:accountant@org invoice:delete: never -> always (AZV010) user:u1 with invoice:i1#parent@project:p1, project:p1#parent@org:o1, org:o1#accountant@user:u1 can now invoice:delete invoice:i1
```

The first row is easy to miss in review: the accountant role can be held by a group, so every member of such a group gains the permission too.

| `code` of a widening row | Meaning |
| --- | --- |
| `AZV010` | A scenario the head policy allows and the base does not. |
| `AZV002` | No such scenario, proven by the exact engine. |
| `AZV007` | No such scenario up to `k` objects per type: not a proof. |
| `AZV090` | The bounded engine was needed and `z3-solver` is missing. |
| `AZV003` | Not decided, the scenario is allowed by the base too, or the holder is `opaque`: the head newly reaches a part the analysis cannot see. |

4. Run the assertions on the head IR as well ([Verify the policy in CI](02-verify-the-policy-in-ci.md)). The diff says what changed; the assertions say whether the result is allowed.

## How it works

- `permissionMatrix(ir)` rates every holder against every permission: `always` (an unconditional path), `conditional` (only through a caveat, exclusion, intersection or priority, or an opaque part) or `never`. `permissionDiff` compares the two matrices.
- For a widening it looks for a scenario on the head policy, as `never(holder, permission)` would, then runs that scenario on the base policy. A scenario the base allows too is not evidence of the change, and the row says so.
- Rows are sorted by holder, then permission. Two equal IRs give no rows and no note.

The full rules: [Comparing two policies](../04-permission-diff.md).

## Variations

- **Gate on the manifest.** `spinajs build` records the policy IR in the manifest (`--authz-ir`, default `authz.ir.json`). `spinajs manifest:diff base.manifest.json head.manifest.json --fail-on widening --out diff.md` then adds an `authz permissions` table and fails on any widening. `--fail-on breaking` fails on a narrowing row, since a holder that loses a permission can break a client ([Authz permissions](../../manifest/diff-and-ci.md#authz-permissions)).
- **Fail only on what the change breaks.** `judgePolicyChange(before, after, assertions, options)` is the verdict the admin-write guard uses. It refuses at the first assertion the change breaks. Under `onUndecided: 'reject'` it also refuses one that was decided on the base and is not on the head. Assertions already violated on the base go to `preexisting` instead of failing.

```ts sample
import { readFile } from 'node:fs/promises';
import { judgePolicyChange, releaseSolver } from '@spinajs/authz-verify';
import type { AssertionSet } from '@spinajs/authz-verify';
import type { PolicyIR } from '@spinajs/authz-ir';

const readIR = async (path: string): Promise<PolicyIR> => JSON.parse(await readFile(path, 'utf8')) as PolicyIR;

export async function failOnNewViolations(basePath: string, headPath: string, assertions: AssertionSet): Promise<string[]> {
  try {
    const verdict = await judgePolicyChange(await readIR(basePath), await readIR(headPath), assertions, { k: 3, onUndecided: 'reject', timeoutMs: 60_000 });
    if (verdict.refusal !== undefined) throw new Error(`${verdict.refusal.code} ${verdict.refusal.message}`);
    return [...verdict.preexisting.map((a) => `already violated before this change: ${a}`), ...verdict.undecided.map((u) => `not decided after this change: ${u.assertion}`)];
  } finally {
    await releaseSolver();
  }
}
```

On the invoices policy, a change that also lets clerks approve fails `onlyVia('invoice:approve', ['role:accountant@org'])` with:

```text
AZV001 onlyVia(invoice:approve, [role:accountant@org]) violated: principal user:u1 with invoice:i1#parent@project:p1, project:p1#parent@org:o1, org:o1#parent@$global:$global, $global:$global#clerk@user:u1 gets invoice:approve allow on invoice:i1
```

## Pitfalls

- **The rows are not the whole change.** A caveat edited under the same holder (`conditional` to `conditional`), a different path for a holder that already had the permission, and ceilings or delegation change no cell. `note` says so when the IRs differ.
- **Opaque parts are invisible.** RBAC rules, a non-global ABAC `scope`, `expiresAt`, condition functions and models without `toIR` never change a cell. A permission that newly reaches one gets a row of holder `opaque` (`AZV003`).
- **Compare like with like.** Compile both sides the same way: a config IR (`authz:compile`) against a live one (`--live`) differs by every stored policy.
- **`judgePolicyChange` runs only the set's own assertions.** The tenant default that `verifyAssertions` adds is not part of it.

## See also

- [Comparing two policies](../04-permission-diff.md)
- [The permission matrix](../02-engines-and-verdicts.md#the-permission-matrix)
- [Manifest diff and CI](../../manifest/diff-and-ci.md)
- [Refuse admin policy writes that break an assertion](05-refuse-admin-policy-writes.md)
