# Read a counterexample

A violated assertion comes with a counterexample: a small data set and one request on which the policy breaks the rule. Read it as rows of your database, decide whether the policy or the assertion is wrong, and keep the scenario as a regression check.

## When to use

- `authz:verify` prints `fail AZV001` and a line that starts with `principal`.
- The admin-write guard refused a policy write with `AZV001` and `detail.counterexample` ([Refuse admin policy writes that break an assertion](05-refuse-admin-policy-writes.md)).
- You fixed a policy and want proof that the broken case stays fixed.

## What you need

- Packages: `@spinajs/authz-verify`, `z3-solver`.
- A failing run ([Check what your policy guarantees](01-check-what-your-policy-guarantees.md)).

## Steps

1. Run the assertions. On the invoices policy of the first recipe, these two fail:

```text
fail AZV001 separated(invoice:approve, invoice:update)    violated (bounded k=3)
     principal user:u1 with group:g3#member@user:u1, org:o3#accountant@group:g3#member, invoice:i1#parent@project:p2, project:p2#parent@org:o3 gets invoice:approve allow, invoice:update allow on invoice:i1
fail AZV001 onlyVia(invoice:read, [role:accountant@org])  violated (bounded k=3)
     principal user:u1 with invoice:i1#parent@project:p3, project:p3#parent@org:o3, $global:$global#clerk@user:u1, org:o3#parent@$global:$global, invoice:i1#owner@user:u1 gets invoice:read allow on invoice:i1
2 error(s), 0 warning(s), 0 info
```

2. Translate each tuple `object#relation@subject` into a fact of your app.

| Tuple | In the app |
| --- | --- |
| `group:g3#member@user:u1` | User u1 is a member of group g3. |
| `org:o3#accountant@group:g3#member` | The members of group g3 hold the accountant role on org o3. |
| `invoice:i1#parent@project:p2`, `project:p2#parent@org:o3` | Invoice i1 belongs to project p2 of org o3. A column relation is the row's column, here `Invoice.project_id`. |
| `$global:$global#clerk@user:u1` | User u1 holds the clerk role globally. |
| `invoice:i1#owner@user:u1` | User u1 wrote invoice i1 (`Invoice.author_id`). |

The end of the line is what the reference evaluator answered on that data: `gets invoice:approve allow, invoice:update allow on invoice:i1`.

3. Decide which side is wrong.
   - `separated(invoice:approve, invoice:update)`: in this policy `invoice:update` is `invoice:approve` minus frozen invoices, so every accountant may do both. If approvers must not edit, the policy is wrong: change the update grant and rerun.
   - `onlyVia(invoice:read, [role:accountant@org])`: a clerk reads the invoices they wrote, on purpose. The assertion is too strict: list the clerk role too.

```ts sample
import { defineAssertions } from '@spinajs/authz-verify';

export default defineAssertions(({ onlyVia }) => [onlyVia('invoice:read', ['role:accountant@org', 'role:clerk'])]);
```

```text
warn AZV007 onlyVia(invoice:read, [role:accountant@org, role:clerk])  holds only up to k=3 (not proven)
0 error(s), 1 warning(s), 0 info
```

4. Keep the counterexample of a policy bug as a regression check. Save it from the verdict, then replay it with `outcome()` after the fix.

```ts sample
import { readFile, writeFile } from 'node:fs/promises';
import { outcome, releaseSolver, verifyAssertions } from '@spinajs/authz-verify';
import type { AssertionSet, Counterexample } from '@spinajs/authz-verify';
import type { PolicyIR } from '@spinajs/authz-ir';

const readIR = async (path: string): Promise<PolicyIR> => JSON.parse(await readFile(path, 'utf8')) as PolicyIR;

export async function saveCounterexamples(irPath: string, assertions: AssertionSet, dir: string): Promise<string[]> {
  const saved: string[] = [];
  try {
    for (const r of await verifyAssertions(await readIR(irPath), assertions)) {
      if (r.verdict.counterexample === undefined) continue;
      const file = `${dir}/${r.label.replace(/[^a-z0-9]+/gi, '-')}.json`;
      await writeFile(file, JSON.stringify(r.verdict.counterexample, null, 2));
      saved.push(file);
    }
  } finally {
    await releaseSolver();
  }
  return saved;
}

/** After the fix, the saved data must no longer let one user both approve and update the invoice. */
export async function approverCannotUpdate(irPath: string, counterexamplePath: string): Promise<void> {
  const cx = JSON.parse(await readFile(counterexamplePath, 'utf8')) as Counterexample;
  const got = await outcome(await readIR(irPath), cx, ['invoice:approve', 'invoice:update']);
  if (got['invoice:approve'] === 'allow' && got['invoice:update'] === 'allow') throw new Error(`still both allowed for ${cx.principal.type}:${cx.principal.id} on ${cx.resource.type}:${cx.resource.id}`);
}
```

## How it works

- A counterexample is a `Scenario` (`principal`, `resource`, `tuples`, optional `context` and `actor`) plus `outcome`, the reference evaluator's answer for each permission of the assertion. A counterexample of the exact engine also carries `path`, the relations it walked.
- Before it is reported, the reference evaluator of `@spinajs/authz-ir` runs it again. A witness the evaluator does not confirm is an analyzer bug (`WitnessRejected`), never a finding.
- The exact engine builds one tuple per step of the path, so its counterexample is already minimal. The bounded engine minimises its model: every tuple and context value left is needed for the answer.
- `outcome(ir, scenario, permissions)` loads the tuples into an in-memory tuple source, column relations as columns, and asks the reference evaluator ([The reference evaluator](../../authz-ir/03-reference-evaluator.md)).

## Variations

- **Shrink a hand-made scenario.** `minimize(ir, scenario, expected)` drops tuples and context values one at a time while every permission keeps the answer in `expected`, such as `{ 'invoice:read': 'allow' }`.
- **Keep a readable copy.** `renderScenario(ir, name, counterexample)` writes YAML with the policy hash it was found on, the tuples, the context and one check per permission. The policy hash tells you when the file no longer matches the compiled policy.
- **One line in your own messages.** `describeCounterexample(cx)` renders the `principal ... gets ... on ...` line the command prints.

## Pitfalls

- **Ids are invented.** `u1`, `g3`, `o3` are fresh names per type, not rows of your database. The solver may return a different counterexample of a bounded verdict on another run, so match a saved one by what it shows, not by its ids.
- **The principal can carry companions or act through an actor.** The line then reads `principal user:u1 (companions service:s1) acting through agent:a1`. Companions are principals of another type that the same request carries, and their grants count for it.
- **A counterexample is about principals without a ceiling**, unless the assertion is `implies(..., { narrowed: true })` ([Narrowed principals](../02-engines-and-verdicts.md#narrowed-principals)).
- **The YAML of `renderScenario` is not a scenario file of `@spinajs/authz-testing`.** `readScenario` there reads `ir` or `ir_file` and `tests` with `check` entries, which this file does not have. Replay a counterexample with `outcome()` as above.
- **Widening an assertion is a decision.** Adding a holder to `onlyVia` to silence a failure also accepts every future path through that holder. Do it when the counterexample shows intended access.

## See also

- [Engines and verdicts: counterexamples](../02-engines-and-verdicts.md#counterexamples)
- [The verdict](../02-engines-and-verdicts.md#the-verdict)
- [Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md): the runtime side, for one real request
