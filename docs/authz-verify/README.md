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
| Construct | Message | Why |
| --- | --- | --- |
| A caveat that compares `principal.type` with a reference (`{ attr: 'resource.kind', eq: { ref: 'principal.type' } }`) | `principal.type compared with resource.kind is not modelled: the search covers the principal types a caveat names as literals` | The search covers only the principal types a caveat names as literals; a type matched through a reference is never searched. |
| A caveat that compares `actor.type` with a reference (`{ attr: 'resource.kind', eq: { ref: 'actor.type' } }`) | `actor.type compared with resource.kind is not modelled: the search covers the actor types a caveat names as literals` | As for `principal.type`: an actor type matched through a reference is never searched. |
| A null test (`{ attr: 'resource.archivedAt', null: false }`) | `a null test on resource.archivedAt is not modelled: the encoding gives every attribute a value` | A missing attribute is null for the engine. |
| No counterexample where a permission must be denied (`implies`) and a caveat reads an attribute | `no counterexample up to k=3, which proves nothing here: doc:delete must be denied, and a request that lacks resource.status is not modelled` | A request that lacks the attribute can be denied where every value allows it. A counterexample that is found is still reported. |

`principal.type` is read as the principal's own type, and each type a caveat names is searched, plus one type none names, so an ABAC policy with `principalTypes` or a `principal.type` condition is decided. A caveat's `principalTypes` also hold for a companion of a listed type, as in the engine, unless the IR records `principal.companions: 'refuse'` (the domain's `authz.principals.companions`); in such a domain the engine denies every principal that carries a companion (`companions_refused`).

Exit codes change for some policies compared with earlier releases. An assertion over a policy with `principalTypes` or a `principal.type` condition turns from `AZV003` to `holds`, `AZV001` or `AZV007`, whether or not the domain refuses companions. An ABAC policy that was not searched before (no relation names a principal type) is searched now, and its assertions can turn from `AZV003` to `AZV001` (exit 1 by default) or `AZV007`. A bounded `holds` that rested on a null test, on an attribute the request may lack or on `principal.type` compared with a reference turns into `AZV003`. A policy that reads `actor.*` (ABAC `actorTypes`) is decided now: its assertions turn from `AZV003` to `holds`, `AZV001` or `AZV007`. An assertion over a relation marked `companionsHold` can turn from `holds` to `AZV001`: a companion's assignment holds for the principal it accompanies. `separated` of two permissions that need different principal types, where either may read a marked relation at any depth, is decided by the bounded engine now: without `z3-solver` it turns from `holds` to `AZV090`. `--fail-on bounded` fails on both; `--fail-on error` passes `AZV003`. An IR file compiled before this release carries `principalTypes` as a `principal.type` condition, which the verifier now reads without companions: recompile it (`spinajs authz:compile`) before you verify it.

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
