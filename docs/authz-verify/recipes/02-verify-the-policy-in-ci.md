# Verify the policy in CI

Run the assertions on every pull request, so a change to roles, relations or policies that breaks a guarantee fails the build with a counterexample on the pull request.

## When to use

- Several people change the authorization models and nobody can review every consequence by hand.
- The committed `authz.ir.json` must match the models the app ships.
- You want GitHub annotations instead of a log to scroll through.

## What you need

- Packages: `@spinajs/authz-verify` and `z3-solver` as development dependencies, `@spinajs/cli`, `@spinajs/authz-orm`.
- An assertions module ([Check what your policy guarantees](01-check-what-your-policy-guarantees.md)).
- `authz.ir.json` committed, written by `npx spinajs authz:compile`.
- For `authz:compile`: the app's configuration and a database it can reach. The command opens the app's database and runs its startup migrations first, `--check` included.

## Steps

1. Fail when the committed IR no longer matches the models. `--check` writes nothing and exits 1 when the file is missing, invalid or holds another policy.
2. Verify the committed IR against the assertions, with annotations and the solver required.
3. Pick the strictness with `--fail-on`.

```yaml
- run: npm ci
- run: npm run build                                  # compiles src/authz.assertions.ts to lib/
- run: npx spinajs authz:compile --check              # authz.ir.json matches the models
- run: npx spinajs authz:verify -a lib/authz.assertions.js --format github --require-solver --fail-on bounded
```

| `--fail-on` | Exit 1 on |
| --- | --- |
| `error` (default) | A violation (`AZV001`), a name the policy lacks (`AZV005`, `AZV006`), `AZV090` with `--require-solver`. |
| `warning` | That, and every warning: `AZV003`, `AZV007`, `AZV090`. |
| `bounded` | Errors, and every assertion that is not proven exactly: `holds only up to k` (`AZV007`), not decided (`AZV003`), no solver (`AZV090`). An exact `holds` that only warns "depends on opaque" passes. |

`--format github` prints workflow commands (`::error`, `::warning`, `::notice`), so each verdict shows as an annotation of the run. `--format json` prints one line, `{ results, summary }`, for a tool of your own.

## How it works

- `authz:verify` reads the IR file and imports the assertions module from the current folder, then runs `verifyAssertions` and prints `formatResults`. It loads `@spinajs/authz-verify` lazily, so production installs without dev dependencies never need it.
- `z3-solver` gets 60 seconds of wall-clock time per query. A query it cannot answer in time is `AZV003` (`not decided: z3 answered unknown: timeout`), so a hard policy does not block the step.
- `authz:compile --check` compares policy hashes, the same SHA-256 the decision records cite ([Policy versions](../../authz-orm/09-policy-versions.md)).

The full option list and codes: [The command](../03-cli.md).

## Variations

- **Verify inside the test suite.** When the IR already exists as a file, call the library from a test instead of the command. `releaseSolver()` stops the solver's threads, so the test process can exit.

```ts sample
import { readFile } from 'node:fs/promises';
import { formatResults, releaseSolver, summarize, verifyAssertions } from '@spinajs/authz-verify';
import type { AssertionSet } from '@spinajs/authz-verify';
import type { PolicyIR } from '@spinajs/authz-ir';

export async function expectPolicyHolds(irPath: string, assertions: AssertionSet): Promise<void> {
  const ir = JSON.parse(await readFile(irPath, 'utf8')) as PolicyIR;
  try {
    const results = await verifyAssertions(ir, assertions, { k: 3, requireSolver: true });
    if (summarize(results).error > 0) throw new Error(formatResults(results, 'text').join('\n'));
  } finally {
    await releaseSolver();
  }
}
```

- **Verify the live policy.** On a staging database, `npx spinajs authz:compile --live -o live.ir.json` compiles the DB-stored ABAC policies in, and `npx spinajs authz:verify --ir live.ir.json` checks what admins changed at run time. RBAC rules stay opaque either way.
- **Check the change itself.** Next to the assertions, compare the policy with the base branch: [Review a policy change before you deploy it](04-review-a-policy-change-before-deploying.md).

## Pitfalls

- **`--fail-on bounded` needs a strong runner.** The 60 s limit is wall-clock time: on a slow or busy machine a query near the limit ends not decided and fails the step. Lower `-k` or use `--fail-on error` where that happens.
- **A missing solver passes by default.** Without `--require-solver`, `AZV090` is a warning and the default `--fail-on error` lets it through. Every assertion that needs the bounded engine then goes unchecked.
- **A stale IR is checked as committed.** `authz:verify` reads the file, not the models. Keep `authz:compile --check` before it, or run `authz:compile` in the job.
- **The assertions path is relative to the current folder**, and the module is imported as is: a `.ts` file must be compiled first.

## See also

- [The command](../03-cli.md)
- [`authz:verify` in the command reference](../../cli/08-command-reference.md#authzverify)
- [Read a counterexample](03-read-a-counterexample.md)
