# The command

`spinajs authz:verify` of `@spinajs/cli` checks the assertions module against a policy IR file and exits 1 when an assertion fails. It loads `@spinajs/authz-verify` lazily: install it, and `z3-solver` for the bounded engine, as development dependencies.

```sh
npm install --save-dev @spinajs/authz-verify z3-solver
npx spinajs authz:compile && npx spinajs authz:verify
```

## Producing the IR file

The IR file is the canonical policy IR as JSON. `npx spinajs authz:compile` of `@spinajs/authz-orm` writes it to `authz.ir.json`: the config policy, with the policy held in database stores as `stored:<model>:<store>` placeholders, which the verifier treats as opaque. To verify the effective policy, stored policies included:

```sh
npx spinajs authz:compile --live -o live.ir.json && npx spinajs authz:verify --ir live.ir.json
```

`authz:compile --check` in CI fails when the committed `authz.ir.json` no longer matches the models ([`spinajs authz:compile`](../authz-orm/09-policy-versions.md#spinajs-authzcompile), [Compiling a domain](../authz-ir/02-compiling-models.md#compiling-a-domain)).

## Options

`--ir` (default `authz.ir.json`), `-a, --assertions` (default `authz.assertions.js`), `-f, --format` (`text`, `json`, `github`), `-k, --bound` (1 to 64, default 3), `--require-solver` and `--fail-on` (`error`, `warning`, `bounded`). The table with every default and the parse errors of `-k` is in the [command reference](../cli/08-command-reference.md#authzverify).

| Format | Prints |
| --- | --- |
| `text` | One line per diagnostic (`ok`, `warn`, `fail`, the code, the assertion and the message), a counterexample under its line, then a summary line. |
| `json` | One line: `{ results, summary }`. |
| `github` | GitHub workflow commands (`::error`, `::warning`, `::notice`), which annotate the run. |

## Diagnostics

| Code | Severity | Meaning |
| --- | --- | --- |
| `AZV001` | error | Violated; the counterexample is printed. |
| `AZV002` | info | Holds, proven by the exact engine: `holds (exact)`. |
| `AZV003` | warning | Not decided, or the verdict depends on an opaque part of the policy. |
| `AZV004` | info | `implies` holds for principals without a ceiling; `{ narrowed: true }` checks ceilings. |
| `AZV005` | error | A holder of `never`, `onlyVia` or the `except` list of `isolated` names no holder of the policy, or is not a string (`names no role or relation of the policy`). The verdict is `unknown`. |
| `AZV006` | error | The assertion names a permission or an `isolated` type the policy does not have (a value that is not a string included), or its `never` glob matches none. The message says which (`names no permission of the policy`, `names no type of the policy`). The verdict is `unknown`: nothing about such a name is proved. |
| `AZV007` | warning | Holds only up to k objects per type, found by the bounded engine: `holds only up to k=N (not proven)`. A counterexample with more objects of a type can still exist. For `isolated(type)` the line also names the permissions it could not search, because their resource type never lies under an object of `type`, once per resource type (`settings:read, settings:update: no settings lies under org ...`): `holds only up to k=2 (not proven); settings:read: no settings lies under org up to k=2, so nothing was searched`. |
| `AZV010` | - | A row of `permissionDiff` ([Comparing two policies](04-permission-diff.md)): a scenario the head policy allows and the base policy does not. |
| `AZV090` | warning | Only the bounded engine could decide and `z3-solver` is not installed; an error with `--require-solver`. |

The command exits 1 when a diagnostic of the `--fail-on` severity or worse is printed: `error` by default, `warning` to fail on undecided assertions too. `bounded` fails on an error and on every assertion that is not proven exactly: a holds only up to k (`AZV007`), a verdict that is not decided (`AZV003` "not decided", including a query `z3-solver` gave up on) and one with no solver (`AZV090`). An exact `holds` that also warns "depends on opaque" passes it.

`z3-solver` gets 60 seconds per query. A query it cannot answer in that time is not decided (`AZV003`, `not decided: z3 answered unknown: timeout`), and the run goes on. One assertion can need many queries, so set a time limit on the CI step too. The limit is wall-clock time: on a slower or busier machine a query near the limit can end not decided, which fails `--fail-on bounded` and `--fail-on warning`.

## What exit code 0 does not say

| Case | What you see |
| --- | --- |
| An assertion is not decided, or `z3-solver` is missing | `warn AZV003` or `warn AZV090`, exit 0. Use `--fail-on bounded` or `--require-solver`. |
| An assertion holds only up to `k` | `warn AZV007`, exit 0. Use `--fail-on bounded`. |

## Example output

For the invoices policy of the verifier's tests (clerks on `$global`, accountants on orgs, invoices under projects under orgs) and these assertions, without `z3-solver`:

```ts
export default defineAssertions(({ implies, never, onlyVia }) => [
  implies('invoice:approve', 'invoice:read'),
  onlyVia('invoice:approve', ['role:accountant@org']),
  never({ holder: 'public', permission: '*:update' }),
]);
```

```text
warn AZV090 implies(invoice:approve, invoice:read)           not verified: z3-solver is not installed; non-monotone assertions are not verified
ok   AZV002 onlyVia(invoice:approve, [role:accountant@org])  holds (exact)
ok   AZV002 never(public, *:update)                          holds (exact)
0 error(s), 1 warning(s), 2 info
```

The exact engine leaves `implies` to the bounded engine here, which needs `z3-solver`. The command exits 0: the only warning is below the default `--fail-on error`. `packages/authz-verify/test/docs-examples.test.ts` checks that this block is what the command prints.

## Related

- [Assertions](01-assertions.md).
- [Engines and verdicts](02-engines-and-verdicts.md).
- [Command reference](../cli/08-command-reference.md#authzverify).
