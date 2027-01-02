# `@spinajs/authz-verify`

Checks an app's authorization assertions against its compiled policy IR: "the public never updates anything", "whoever may approve an invoice may read it". A development and CI tool: runtime code never imports it. The `spinajs authz:verify` command of `@spinajs/cli` runs it.

```sh
npm install --save-dev @spinajs/authz-verify
npx spinajs authz:verify --ir authz.ir.json --assertions authz.assertions.js
```

The assertions file's default export is `defineAssertions(({ implies, separated, isolated, onlyVia, never }) => [...])`. `never({ holder, permission })` takes a permission glob (`*:update`); the other kinds take exact permission names. Names are case-sensitive, as in the permission registry.

`z3-solver` is an optional peer: without it the exact engine still runs, and what only the bounded engine can decide is reported as `AZV090`. Install it (`npm install --save-dev z3-solver`) in development and CI only.

At runtime, `AssertionWriteGuard` of `@spinajs/authz-orm` checks admin policy writes against the same assertions file: [The admin-write guard](05-admin-write-guard.md).

Every verdict says how it was reached, and fails closed:

- `holds (exact)`: proven by the exact engine for every data set;
- `holds only up to k=N (not proven)`: no counterexample with at most N objects per type, found by the bounded engine;
- `depends on opaque`: the policy has parts the analysis cannot see (models without `toIR`, custom combinators, condition functions, RBAC rules, stored policy placeholders); a verdict over them also warns `AZV003`.

## Pages

| Page | What it covers |
| --- | --- |
| [Assertions](01-assertions.md) | `defineAssertions`, the five kinds, holder names, policies for everyone, names that are checked and those that are not. |
| [Engines and verdicts](02-engines-and-verdicts.md) | The exact and the bounded engine, what is not decided, default assertions, `Verdict`, `permissionMatrix`, counterexamples. |
| [The command](03-cli.md) | Producing the IR file, `spinajs authz:verify`, the diagnostics and exit codes, an example run. |
| [Comparing two policies](04-permission-diff.md) | `permissionDiff` and the `authz permissions` table of `spinajs manifest:diff`. |
| [Recipes](recipes/README.md) | Task-first guides: writing assertions, CI, counterexamples, reviewing policy changes, guarding admin writes. |

The policy IR itself is described in [`@spinajs/authz-ir`](../authz-ir/README.md).

## Diagnostics

The codes, `--fail-on` and the `z3-solver` time limit: [Diagnostics](03-cli.md#diagnostics).

## What the bounded engine does not decide

See [What the bounded engine does not decide](02-engines-and-verdicts.md#what-the-bounded-engine-does-not-decide).

## Comparing two policies

`permissionDiff(base, head, options?)` lists the holder x permission cells whose rating changed between two policies, with evidence for every widening: [Comparing two policies](04-permission-diff.md).

## A misspelt permission

See [A misspelt permission](01-assertions.md#a-misspelt-permission).

## Holder names

See [Holder names](01-assertions.md#holder-names).

## Subject sets kept inside an object

See [Subject sets kept inside an object](02-engines-and-verdicts.md#subject-sets-kept-inside-an-object).

## Default assertions

See [Default assertions](02-engines-and-verdicts.md#default-assertions).

## Names that are not checked

See [Names that are not checked](01-assertions.md#names-that-are-not-checked).
