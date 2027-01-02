# @spinajs/authz-verify

For editing this package. Behaviour and API: [docs/authz-verify/README.md](../../docs/authz-verify/README.md).
A wrong `holds` is the worst bug here: CI prints it as a proof, and the admin-write guard lets the write through.

## Test

From `packages/authz-verify`, one file or one test:
`npx mocha --no-config --extension ts --node-option experimental-specifier-resolution=node --node-option loader=ts-node/esm --timeout 60000 test/undefined-names.test.ts --grep "<name>" --bail`.

- No live service. Suites that need `z3-solver` skip themselves and print a line when it is missing: read the output, a
  green run may have proved nothing about the bounded engine.
- A test that starts Z3 calls `releaseSolver()` in `after`.
- `test/oracle.ts` is a brute-force reading of `never`. Keep it free of imports from `src/`, or it agrees with every
  bug.
- After a change in `smt/`, also run `packages/authz-abac/test/verify-agreement.test.ts`: it compares verdicts with the
  real ABAC engine on random policies. It loads the compiled `lib/`, so build this package first.

## Invariants

- **What an engine cannot decide is `unknown`, never `holds`.** Inside `smt/`, throw `Unsupported` for anything the
  encoding does not model exactly; `bounded()` turns it into `unknown`. Leaving a part out without a word is a false
  proof.
- **Every `violated` is run through `IREvaluator` first.** The exact engine throws `WitnessRejected` when the evaluator
  disagrees (`separated` answers `unknown` instead). The bounded engine blocks the model and searches on, and after a
  rejected model a search that finds nothing is `unknown`, not `holds`.
- **`graph.ts` and `smt/encode.ts` follow `authz-ir/src/eval/check.ts`.** The evaluator defines the meaning: a column
  holds only a direct subject, a `self` tupleset stays on the object, a tuple's caveat reads the principal as the actor,
  `companionsHold` counts a companion's tuples. A rule in one engine only makes them disagree.
- **`reachers` may list too much, never too little.** `never` proves with "no holder found", so the automaton keeps the
  base of an exclusion and the permit side of a `priority`, marked conditional.
- **A name the IR does not define is opaque**, not empty. A holder or permission the policy does not have is an error
  with an `unknown` verdict (`AZV005`, `AZV006`): engines find nothing for a typo, and that would read as a proof.
- **Nothing to search is `unknown`.** No principal type, or one object of the isolated type, proves nothing. The one
  exception is `isolated` where no resource lies under the type, and that verdict names the permissions.
- **Engines read one type per permission.** Analyse the views of `bindingViews()`, never an IR whose bindings have
  `also`.
- **Only `smt/z3.ts` imports `z3-solver`, and lazily.** It is an optional peer; without it the verdict is `AZV090`.

## Where a change reaches further

- `packages/cli/src/verify-module.ts` and `packages/authz-orm/src/verify/admin-write-guard.ts` declare by hand the
  functions they call (this package is an optional peer there). The compiler does not see a changed signature or result.
- `compliance` prints `permissionMatrix` and `accessOf` in its report; `manifest:diff` of `cli` prints the rows of
  `permissionDiff`; tests of `authz-abac`, `authz-fs` and `tenancy-orm` verify their policies with this package.
- A new or changed code: its severity in `verdictLine()` (`assertions.ts`), which `summarize()` and `failsRun` (in `cli`)
  turn into the exit code; the diagnostics table in `docs/authz-verify/03-cli.md`; and `refusalOf` in `guard.ts` when
  the guard must refuse it. A new verdict `result` or `engine` also needs `failsRun`.
- The printed lines: `test/docs-examples.test.ts` compares them with the block in `docs/authz-verify/03-cli.md`.
- A construct that becomes decided or undecided changes exit codes in apps: update "What the bounded engine does not
  decide" in `docs/authz-verify/02-engines-and-verdicts.md` and say so in the changeset.
- `releaseSolver()` stops the threads of every caller in the process: call it at the end of a process or a suite.
  `within()` in `guard.ts` calls it when a verdict takes too long.

## Old patterns

They break the rules of `shared-helpers` and `using-di`. The helpers come from `@spinajs/util`. Do not copy them:

- `loading` in `smt/z3.ts`, state of the module: `onceAsync()`. Keep one Z3 for all searches, a start is slow.
- `missing()` in `smt/z3.ts`: `importIfInstalled()`, as `cli` does.
- The timer race of `within()` in `guard.ts`: `settleWithin()`. It never rejects, so throw a rejected result on.
- `own()` in five files: `Object.hasOwn`. The one in `assertions.ts` also refuses a key that is no string: keep that check.
  `UNSAFE` in `smt/caveats.ts`: `UNSAFE_KEYS`.
