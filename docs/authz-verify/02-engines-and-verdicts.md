# Engines and verdicts

Two engines decide an assertion, and neither guesses: what an engine cannot decide is `unknown` with the reason in its message, never `holds`. A model without `toIR` is the exception: the verdict is about the other models only, and `authz:verify` warns. A model that can permit needs `toIR`. Every verdict is about principals without a ceiling or delegation; [Narrowed principals](#narrowed-principals) says which verdicts carry over to principals with them.

## The exact engine

The exact engine reads the policy as a rewrite automaton (`RewriteAutomaton`): each path from a permission to a holder consumes tuples, and the set of paths is a regular language. `implies(a, b)` is the inclusion of `a`'s language in `b`'s, `onlyVia` and `never` read the holders that reach a permission (`reachers`). A path is accepted in one of two states: the principal is the object the path reached (or any principal after a wildcard tuple), or the rewrite holds for every principal (an anyone term, `{ intersection: [] }`).

It decides the monotone fragment of a policy, for every data set: union, `this`, `computed` and `tupleToUserset`. A verdict it gives is `exact`. A `violated` comes with a witness, a scenario of concrete tuples, which the reference evaluator of `@spinajs/authz-ir` runs again before it is reported; a witness the evaluator does not confirm is an analyzer bug (`WitnessRejected`), never a finding. A path that crosses an intersection, an exclusion, a caveat or a `priority` is conditional, and so is a permission that reaches an opaque rewrite: the exact engine leaves an assertion that depends on one to the bounded engine.

## The bounded engine

The bounded engine builds every data set up to `k` objects per type (default 3, `-k` on the command line) and asks an SMT solver, `z3-solver`, for one on which the assertion fails. It searches one universe per principal type that the relations name, and a `user` when they name none. A model the reference evaluator rejects is excluded and the search goes on; after 8 rejections the verdict is `unknown` (`the reference evaluator rejected a model, so the search is not complete`).

A counterexample it finds is `violated`. No counterexample is `holds` with `engine: 'bounded'` and `bound: k` (`AZV007`, `holds only up to k=N (not proven)`): a counterexample with more objects can still exist. An `ipaddress` comparison, a pattern operator (`like`, `glob`, `wildcard`) and a condition function are free variables the solver may set either way, listed as opaque. Without `z3-solver` the bounded engine answers `unknown` with `AZV090`.

Two limits do not follow `k`:

- **Depth.** The search follows at most 8 tuple hops from the resource, the default `authz.rebac.limit.maxDepth`. A larger `-k` does not raise it. The exact engine has no depth limit.
- **Time.** `z3-solver` gets 60 seconds per query, not per assertion. An assertion runs at least one query per principal type and actor type, for each permission it covers, and one more after each rejected model. There is no limit for a whole run.

## What the bounded engine does not decide

The bounded engine answers `holds` only for what its search covers of what the real engine accepts. It searches `k` objects per type and one principal under any id, with a companion of each type a caveat's `principalTypes` lists or a relation marked `companionsHold` admits (every RBAC role, and the `owner`, `self` and `@Relation` columns of `@spinajs/authz-orm`), or without one, acting for itself or with an actor apart from it where a caveat reads `actor.*` (one of each type `actor.type` is compared with, and one of a type none names). A companion's stored subjects on a marked relation hold it for the principal, as in the engines. It searches only requests where every attribute a caveat reads is present. A policy whose relations name no principal type, such as an ABAC policy that permits "every principal", is searched with a `user`. A caveat that reads `principal.id` names the counterexample's principal, so a condition on the id and the owner check (`{ attr: 'resource.ownerId', eq: { ref: 'principal.id' } }`) are decided.

What falls outside that space is not decided (`AZV003`, `not decided: <message>`), never guessed:

| Construct | Message | Why |
| --- | --- | --- |
| A caveat that compares `principal.type` or `actor.type` with a reference (`{ attr: 'resource.kind', eq: { ref: 'principal.type' } }`) | `principal.type compared with resource.kind is not modelled: the search covers the principal types a caveat names as literals` | The search covers only the types a caveat names as literals; a type matched through a reference is never searched. |
| A null test (`{ attr: 'resource.archivedAt', null: false }`) | `a null test on resource.archivedAt is not modelled: the encoding gives every attribute a value` | A missing attribute is null for the engine. |
| No counterexample where a permission must be denied (`implies`) and a caveat reads an attribute | `no counterexample up to k=3, which proves nothing here: doc:delete must be denied, and a request that lacks resource.status is not modelled` | A request that lacks the attribute can be denied where every value allows it. A counterexample that is found is still reported. |
| Less than or greater than on a string (`{ attr: 'env.now', lt: '2027-01-01T00:00:00Z' }` in an ABAC policy) | `lt on string env.now` | Strings are searched for equality only. ABAC compiles a date, and a comparison with a `ref`, to a string. |
| `in` or `nin` with a reference (`{ attr: 'resource.team', in: { ref: 'principal.teams' } }`) | `in on resource.team needs a list` | Only a list of literals is searched. |

Two limits the engine does not report:

- Two conditions that read the same value stored with a tuple are searched with one value for both tuples. Do not rely on a bounded `holds` between two such relations.
- Declare a number as `double`. An `int` parameter is searched as whole numbers only.

`principal.type` is read as the principal's own type: each type a caveat compares it with or lists in `principalTypes` is searched, plus one type none names, so an ABAC policy with `principalTypes` or a `principal.type` condition is decided; one with `actorTypes` is decided through the actor search above. A caveat's `principalTypes` also hold for a companion of a listed type, as in the engine. Where the IR records `principal.companions: 'refuse'` (the domain's `authz.principals.companions`), the search places no companion: the engine denies every principal that carries one (`companions_refused`).

Exit codes change for some policies compared with earlier releases. An assertion over a policy with `principalTypes` or `actorTypes` turns from `AZV003` to `holds`, `AZV001` or `AZV007`. An ABAC policy that was not searched before (no relation names a principal type) is searched now, and its assertions can turn from `AZV003` to `AZV001` (exit 1 by default) or `AZV007`. A bounded `holds` that rested on a null test, on an attribute the request may lack, or on `principal.type` or `actor.type` compared with a reference turns into `AZV003`. An assertion over a relation marked `companionsHold` can turn from `holds` to `AZV001`: a companion's assignment holds for the principal it accompanies. `separated` of two permissions that need different principal types, where either may read a marked relation at any depth, is decided by the bounded engine now: without `z3-solver` it turns from `holds` to `AZV090`. `--fail-on bounded` fails on both; `--fail-on error` passes `AZV003`. An IR file compiled before this release carries `principalTypes` as a `principal.type` condition, which the verifier now reads without companions: recompile it (`spinajs authz:compile`) before you verify it.

The verifier is tested against the real ABAC engine: the agreement test of `@spinajs/authz-abac` draws policies and requests and compares the verdicts with what the engine decides.

## Subject sets kept inside an object

A relation with `setsWithin: ['tenant']` (written by `authz-rbac` from `authz.rbac.setsWithin`) keeps its subject sets inside the objects of that type: the bounded engine lets a tuple `object#relation@set#member` stand only where every `tenant` above the set lies above `object` too. Without the field, a set of one tenant can be given a role in another, and `isolated('tenant')` finds that path.

## Default assertions

`verifyAssertions` (and so `spinajs authz:verify`) adds `isolated('tenant', { except: ['public'] })` after the set's own assertions when the policy states the tenant rule, a relation with `setsWithin` naming `tenant`, and the set has no `isolated` assertion of type `tenant`. `defaultAssertions(ir, set)` returns what is added; `VerifyOptions.defaults: false` turns it off. A policy that only has a type named `tenant` gets no default: without the rule a set of one tenant may hold a role in another, and the assertion would be violated by construction. `spinajs authz:verify` runs only with an assertions module, so the default applies to an app that has one; the output lists it as `isolated(tenant, except public)` like an own assertion. A grant to everyone (`user:*`) reaches every principal by definition, so the default excuses it: since every RBAC role relation admits `<type>:*`, every role at a tenant would otherwise be a counterexample, and the default could not tell a set that crosses tenants from a grant to everyone. The policy cannot show whether anyone made such a grant inside a tenant either: `never(public, P)` is violated for every permission a role grants. Find grants to `user:*` at tenant scopes among the stored assignments. `public` also matches an anyone term (an ABAC permit to everyone): the default reports each permission one reaches as not decided (`AZV003`) and does not search it. An own `isolated('tenant', …)` replaces the default; list `'public'` in it too, as the default does (`isolated('tenant', { except: ['public', 'role:support@$global'] })`), or every RBAC role is a counterexample.

## Narrowed principals

- A ceiling only removes allows (its `roles` never lift a deny), and so does `delegation: 'intersect'`, so `never`, `onlyVia`, `separated`, `isolated` and the permission matrix hold for narrowed principals too.
- Under `delegation: 'inherit'` the evaluator answers for the delegate, so a verdict speaks about the delegate at the end of the chain, not about the agent's own grants.
- `implies(a, b)` does not survive a ceiling whose `permissions` list `a` and not `b`: it holds for principals without a ceiling and says so with `AZV004` (info) on a policy that compiles ceilings.
- `implies(a, b, { narrowed: true })` checks ceilings and answers with a counterexample.

## The verdict

`verifyAssertion(ir, assertion, options)` returns a `Verdict`; `verifyAssertions(ir, set, options)` returns one `AssertionResult` per assertion, with its label and diagnostics.

| Field | Meaning |
| --- | --- |
| `result` | `holds`, `violated` or `unknown`. |
| `engine` | `exact` or `bounded`. |
| `bound` | The `k` of a bounded verdict. |
| `counterexample` | The scenario that breaks the assertion: principal, resource, tuples, context, the path, and what the reference evaluator answered for each permission. |
| `opaque` | The parts of the policy the analysis cannot see: `ir.opaque` plus the opaque rewrites the permissions reach. A verdict with opaque parts also warns "depends on opaque" (`AZV003`). |
| `code` | `AZV090`, `AZV006` or `AZV005` when the verdict was not analysed for that reason. |
| `message` | Why an `unknown` was not decided. On a bounded `holds`, the permissions `isolated` did not search. |

The diagnostic codes are listed in [Diagnostics](03-cli.md#diagnostics).

The options of both functions (`verifyAssertion` reads the first three):

| Option | Default | Meaning |
| --- | --- | --- |
| `k` | `3` | Objects per type in the bounded search. At least 1; `isolated` needs 2. |
| `attempts` | `8` | Models the reference evaluator may reject before the verdict is `unknown`. |
| `solver` | `z3-solver`, when installed | A function that returns the solver, or `undefined` for none. |
| `requireSolver` | `false` | `true` makes `AZV090` an error. |
| `defaults` | `true` | `false` leaves out the default assertions. |

## The permission matrix

`permissionMatrix(ir)` rates each holder against each permission: `always` (an unconditional path), `conditional` (only through non-monotone parts, or the permission reaches an opaque part) or `never`. `cells` holds a holder's own paths, `everyone` what every principal holds through an anyone term, and `accessOf(matrix, holder, permission)` gives the two together, which is what `never(holder, permission)` answers. `permissionDiff` compares two matrices ([Comparing two policies](04-permission-diff.md)).

## Counterexamples

`minimize(ir, scenario, expected)` drops the tuples and context a counterexample does not need while every permission keeps its answer. `renderScenario(ir, name, counterexample)` writes it as a native `.authz.yaml` scenario: the policy hash it was found on, the tuples (column relations as tuples of their relation), the context and one check per permission with the answer the reference evaluator gave, so the scenario runner reproduces it against the real engine.

## Related

- [Assertions](01-assertions.md).
- [The reference evaluator](../authz-ir/03-reference-evaluator.md).
