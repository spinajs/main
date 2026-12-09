# Comparing two policies

`permissionDiff(base, head, options?)` tells which holders gained or lost a permission between two policy IRs, with evidence for every gain. `spinajs manifest:diff` calls it when both manifests carry a policy IR (see [Manifest diff and CI](../manifest/diff-and-ci.md#authz-permissions)).

```ts
import { describeWidening, permissionDiff } from '@spinajs/authz-verify';

const { rows, note } = await permissionDiff(baseIR, headIR, { k: 3 });
for (const row of rows) console.log(row.holder, row.permission, row.before, '->', row.after, row.code, row.widening ? describeWidening(row) : '');
```

## Cells

A cell is one holder against one permission, rated by the exact engine as in `permissionMatrix`:

- `always`: the holder reaches the permission over an unconditional path;
- `conditional`: only through a caveat, an exclusion, an intersection or a priority chain;
- `never`: no path.

A holder is a role on a type (`role:accountant@org`), a stored relation (`invoice#owner`), a public wildcard (`public:doc#viewer`) or an anyone term (`anyone:doc#abac_permit_doc_read`, an ABAC policy for every principal). A row appears where the rating changed. Rows are sorted by holder key, then permission. `widening` is true when the rating rose.

## What a widening row says

| `code` | Meaning |
| --- | --- |
| `AZV010` | `counterexample` is a scenario the reference evaluator allows on the head policy and does not allow on the base one. `baseOutcome` is what the base answers on it. |
| `AZV002` | No scenario, proven by the exact engine. |
| `AZV007` | No scenario up to `k` objects per type, found by the bounded engine: not a proof. |
| `AZV090` | The bounded engine was needed and `z3-solver` is not installed. |
| `AZV003` | Not decided (the message of the bounded engine is in `note`), or the scenario found is allowed by the base policy too, or the row's holder is `opaque`. |

`engine` names the engine that answered, and `bound` its `k` when it was the bounded one. For a cell that became `always`, the scenario is the holder's own unconditional path, re-run on the head policy: the same on every run. For a cell that became `conditional`, it is what `never(holder, permission)` finds on the head policy, which may go through an anyone term, because `never` counts those for every holder. A bounded counterexample is minimised, but the solver may return another one on another run. Either way the scenario is then run on the base policy: a scenario the base allows too is not evidence of the change, and the row says so (`AZV003`, `the scenario found is allowed by the base policy too`).

`describeWidening(row)` renders a row as one line:

```text
user:u1 with invoice:i1#parent@project:p1, project:p1#parent@org:o1, org:o1#accountant@user:u1 can now invoice:delete invoice:i1
role:accountant@org may now invoice:update (conditional); no counterexample: solver unavailable (AZV090)
```

## What the diff does not see

- A change that keeps a cell's rating: `conditional` to `conditional` (a caveat, a deny policy or an exclusion edited under the same holder), or a different path for a holder that already had the permission.
- Opaque parts: RBAC rules, a non-global ABAC `scope`, `expiresAt`, condition functions, a custom combinator, models without `toIR`. A permission that newly reaches one changes no cell, so it gets a row of its own: `{ holder: 'opaque', after: 'conditional', widening: true, code: 'AZV003', note: "the head policy reaches rewrite 'stored:rbac:authz_rule' here, which the analysis cannot see" }`.
- Principal narrowing (ceilings, delegation): the matrix is about principals without either.

So the rows are never called the whole change. When the two IRs differ, `note` is either `the policies differ, but no holder x permission cell does: the change is outside what the matrix compares` (no row) or `the rows are the cells whose rating changed; a change that keeps a cell's rating is not listed`. Two equal IRs give `{ rows: [] }` without a note.
