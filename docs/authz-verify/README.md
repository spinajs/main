# `@spinajs/authz-verify`

Checks an app's authorization assertions against its compiled policy IR: "the public never updates anything", "whoever may approve an invoice may read it". A development and CI tool: runtime code never imports it. The `spinajs authz:verify` command of `@spinajs/cli` runs it.

```sh
npm install --save-dev @spinajs/authz-verify
npx spinajs authz:verify --ir authz.ir.json --assertions authz.assertions.js
```

The assertions file's default export is `defineAssertions(({ implies, separated, isolated, onlyVia, never }) => [...])`. `never({ holder, permission })` takes a permission glob (`*:update`); the other kinds take exact permission names. Names are case-sensitive, as in the permission registry.

`z3-solver` is an optional peer: without it the exact engine still runs, and what only the bounded engine can decide is reported as `AZV090`. Install it (`npm install --save-dev z3-solver`) in development and CI only.
At runtime, `AssertionWriteGuard` of `@spinajs/authz-orm` checks admin policy writes against the same assertions file: [The admin-write guard](05-admin-write-guard.md).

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
| `AZV010` | - | A row of `permissionDiff` (below): a scenario the head policy allows and the base policy does not. |
| `AZV090` | warning | Only the bounded engine could decide and `z3-solver` is not installed; an error with `--require-solver`. |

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
| A caveat that reads `principal.type`, such as an ABAC policy's `principalTypes`, while the IR does not record `principal.companions: 'refuse'` | `principal.type is not modelled: the ABAC engine also matches a policy's principalTypes against the principal's companions, which the reference evaluator does not have` | The engine also accepts a principal whose companion has the type. |
| A caveat that compares `principal.type` with a reference (`{ attr: 'resource.kind', eq: { ref: 'principal.type' } }`) | `principal.type compared with resource.kind is not modelled: the search covers the principal types a caveat names as literals` | The search covers only the principal types a caveat names as literals; a type matched through a reference is never searched. |
| A caveat that compares `actor.type` with a reference (`{ attr: 'resource.kind', eq: { ref: 'actor.type' } }`) | `actor.type compared with resource.kind is not modelled: the search covers the actor types a caveat names as literals` | As for `principal.type`: an actor type matched through a reference is never searched. |
| A null test (`{ attr: 'resource.archivedAt', null: false }`) | `a null test on resource.archivedAt is not modelled: the encoding gives every attribute a value` | A missing attribute is null for the engine. |
| No counterexample where a permission must be denied (`implies`) and a caveat reads an attribute | `no counterexample up to k=3, which proves nothing here: doc:delete must be denied, and a request that lacks resource.status is not modelled` | A request that lacks the attribute can be denied where every value allows it. A counterexample that is found is still reported. |

So an ABAC policy with `principalTypes` is not decided by either engine. Exit codes change for some policies compared with earlier releases. An ABAC policy that was not searched before (no relation names a principal type) is searched now, and its assertions can turn from `AZV003` to `AZV001` (exit 1 by default) or `AZV007`. A bounded `holds` that rested on a null test, on an attribute the request may lack or on `principal.type` turns into `AZV003`. A policy that reads `actor.*` (ABAC `actorTypes`) is decided now: its assertions turn from `AZV003` to `holds`, `AZV001` or `AZV007`. An assertion over a relation marked `companionsHold` can turn from `holds` to `AZV001`: a companion's assignment holds for the principal it accompanies. `separated` of two permissions that need different principal types, where either may read a marked relation at any depth, is decided by the bounded engine now: without `z3-solver` it turns from `holds` to `AZV090`. `--fail-on bounded` fails on both; `--fail-on error` passes `AZV003`.

Elsewhere an ABAC policy with `principalTypes` is not decided by either engine.

Exit codes change for some policies compared with earlier releases. In a domain that refuses companions, an assertion over a policy with `principalTypes` turns from `AZV003` to `holds`, `AZV001` or `AZV007`. An ABAC policy that was not searched before (no relation names a principal type) is searched now, and its assertions can turn from `AZV003` to `AZV001` (exit 1 by default) or `AZV007`. A bounded `holds` that rested on a null test, on an attribute the request may lack or on `principal.type` turns into `AZV003`. A policy that reads `actor.*` (ABAC `actorTypes`) is decided now: its assertions turn from `AZV003` to `holds`, `AZV001` or `AZV007`. An assertion over a relation marked `companionsHold` can turn from `holds` to `AZV001`: a companion's assignment holds for the principal it accompanies. `separated` of two permissions that need different principal types, where either may read a marked relation at any depth, is decided by the bounded engine now: without `z3-solver` it turns from `holds` to `AZV090`. `--fail-on bounded` fails on both; `--fail-on error` passes `AZV003`.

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
