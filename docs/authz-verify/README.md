# `@spinajs/authz-verify`

Checks an app's authorization assertions against its compiled policy IR: "the public never updates anything", "whoever may approve an invoice may read it". A development and CI tool: runtime code never imports it. The `spinajs authz:verify` command of `@spinajs/cli` runs it.

```sh
npm install --save-dev @spinajs/authz-verify
npx spinajs authz:verify --ir authz.ir.json --assertions authz.assertions.js
```

The assertions file's default export is `defineAssertions(({ implies, separated, isolated, onlyVia, never }) => [...])`. `never({ holder, permission })` takes a permission glob (`*:update`); the other kinds take exact permission names. Names are case-sensitive, as in the permission registry.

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

The command exits 1 when a diagnostic of the `--fail-on` severity or worse is printed: `error` by default, `warning` to fail on undecided assertions too. `bounded` fails on an error and on every assertion that is not proven exactly: a holds only up to k (`AZV007`), a verdict that is not decided (`AZV003` "not decided", including a query `z3-solver` gave up on) and one with no solver (`AZV090`). An exact `holds` that also warns "depends on opaque" passes it.

`z3-solver` gets 60 seconds per query. A query it cannot answer in that time is not decided (`AZV003`, `not decided: z3 answered unknown: timeout`), so a hard policy does not block a CI step. The limit is wall-clock time: on a slower or busier machine a query near the limit can end not decided, which fails `--fail-on bounded` and `--fail-on warning`.

## What the bounded engine does not decide

The bounded engine answers `holds` only for what its search covers of what the real engine accepts. It searches `k` objects per type, one principal without companions that acts for itself, under any id, and requests where every attribute a caveat reads is present. A policy whose relations name no principal type, such as an ABAC policy that permits "every principal", is searched with a `user`. A caveat that reads `principal.id` names the counterexample's principal, so a condition on the id and the owner check (`{ attr: 'resource.ownerId', eq: { ref: 'principal.id' } }`) are decided.

What falls outside that space is not decided (`AZV003`, `not decided: <message>`), never guessed:

| Construct | Message | Why |
| --- | --- | --- |
| A caveat that reads `principal.type`, such as an ABAC policy's `principalTypes`, while the IR does not record `principal.companions: 'refuse'` | `principal.type is not modelled: the ABAC engine also matches a policy's principalTypes against the principal's companions, which the reference evaluator does not have` | The engine also accepts a principal whose companion has the type. |
| A caveat that compares `principal.type` with a reference (`{ attr: 'resource.kind', eq: { ref: 'principal.type' } }`) | `principal.type compared with resource.kind is not modelled: the search covers the principal types a caveat names as literals` | The search covers only the principal types a caveat names as literals; a type matched through a reference is never searched. |
| A caveat that reads `actor.*`, such as `actorTypes` | `actor.type is not modelled: the reference evaluator has no actor apart from the principal` | The engine lets an agent act for a user. |
| A null test (`{ attr: 'resource.archivedAt', null: false }`) | `a null test on resource.archivedAt is not modelled: the encoding gives every attribute a value` | A missing attribute is null for the engine. |
| No counterexample where a permission must be denied (`implies`) and a caveat reads an attribute | `no counterexample up to k=3, which proves nothing here: doc:delete must be denied, and a request that lacks resource.status is not modelled` | A request that lacks the attribute can be denied where every value allows it. A counterexample that is found is still reported. |

Where the IR records `principal.companions: 'refuse'` (the domain's `authz.principals.companions`), `principal.type` is read as the principal's own type and each type a caveat names is searched, plus one type none names, so an ABAC policy with `principalTypes` is decided. In such a domain the engine denies every principal that carries a companion (`companions_refused`).

Elsewhere an ABAC policy with `principalTypes` is not decided by either engine.

Exit codes change for some policies compared with earlier releases. In a domain that refuses companions, an assertion over a policy with `principalTypes` turns from `AZV003` to `holds`, `AZV001` or `AZV007`. An ABAC policy that was not searched before (no relation names a principal type) is searched now, and its assertions can turn from `AZV003` to `AZV001` (exit 1 by default) or `AZV007`. A bounded `holds` that rested on a null test, on an attribute the request may lack, on `principal.type` or on `actor.*` turns into `AZV003`. `--fail-on bounded` fails on both; `--fail-on error` passes `AZV003`.

## Comparing two policies

`permissionDiff(base, head, options?)` lists the holder x permission cells whose rating (`never`, `conditional`, `always`, as in `permissionMatrix`) changed between two policies, sorted by holder, then permission. A widening row carries what decided it:

| Code | Meaning |
| --- | --- |
| `AZV010` | A counterexample the reference evaluator allows on the head policy and not on the base one. |
| `AZV002` | No scenario, proven by the exact engine. |
| `AZV007` | No scenario up to `k` objects per type (the bounded engine): not a proof. |
| `AZV090` | No `z3-solver`. |
| `AZV003` | Not decided, or the scenario found is allowed by the base policy too, or the row's holder is `opaque`. |

A permission that newly reaches an opaque part of the policy gets a row of holder `opaque`. What a cell is, how a counterexample is found and checked against the base policy, and what the diff does not see: [Comparing two policies](04-permission-diff.md). `spinajs manifest:diff` shows the rows as its `authz permissions` table.

## A misspelt permission

```ts
export default defineAssertions(({ implies, never }) => [
  implies('folder:update', 'folder:read'),
  never({ holder: 'public', permission: 'folder:updaet' }),
]);
```

```text
ok   AZV002 implies(folder:update, folder:read)  holds (exact)
fail AZV006 never(public, folder:updaet)         folder:updaet names no permission of the policy
1 error(s), 0 warning(s), 1 info
```

The command exits 1. Every engine has nothing to search for a name the policy does not know, so without this check the second line would read `holds (exact)`: a typo would pass CI as a proof. A name that is empty or has blanks around it is printed in quotes (`' invoice:read '`).

## Holder names

A holder is a string, written in the same letter case as the policy, in one of these forms; anything else is `AZV005`:

- `public`: the wildcard subject. Every RBAC role relation admits `<type>:*` for each principal type, as the engine honours an assignment to `user:*`, so `never(public, P)` is violated for every permission an assignable RBAC role grants without an `owner`, `self` or `@Relation` intersection;
- `role:<role>`: a role the IR lists in `principal.roles` (RBAC lists the roles that can be assigned), on any type;
- `role:<role>@<type>`: such a role with a grant on that type (`role:clerk@org` is `AZV005` when clerk is granted only on `$global`);
- `<type>#<relation>` or `public:<type>#<relation>`: a stored relation of the type, not a permission. A role that `rbacToIR` compiled is the relation `role__<role>` (`org#role__accountant`); select it as `role:<role>` or `role:<role>@<type>`;
- `anyone:<type>#<permission>`: a permission of the type. Only the one that holds for every principal (an anyone term) is ever matched. Any other permission name is accepted but matches nothing, and that gives no false proof: `never` counts an anyone term whatever its holder says, and in `onlyVia` or `except` the holder excepts nothing, so the answer is only stricter.

```text
fail AZV005 never(role:clrek, invoice:read)  role:clrek names no role or relation of the policy
```

Without this check `never` of a misspelt holder would read `holds (exact)`: no path reaches a holder the policy does not have. An assertions file is plain JavaScript, so it can also hold a value that is not a string, such as `holder: ['role:accountant']`. Such a holder is `AZV005`, and such a permission or `isolated` type is `AZV006`; the value is printed as JSON (`never(["role:accountant"], invoice:read)`). An assertion that names both an unknown permission and an unknown holder reports only `AZV006`; the holder is checked once the permission is fixed.

## Subject sets kept inside an object

A relation with `setsWithin: ['tenant']` (written by `authz-rbac` from `authz.rbac.setsWithin`) keeps its subject sets inside the objects of that type: the bounded engine lets a tuple `object#relation@set#member` stand only where every `tenant` above the set lies above `object` too. Without the field, a set of one tenant can be given a role in another, and `isolated('tenant')` finds that path.

## Default assertions

`verifyAssertions` (and so `spinajs authz:verify`) adds `isolated('tenant', { except: ['public'] })` after the set's own assertions when the policy states the tenant rule, a relation with `setsWithin` naming `tenant`, and the set has no `isolated` assertion of type `tenant`. `defaultAssertions(ir, set)` returns what is added; `VerifyOptions.defaults: false` turns it off. A policy that only has a type named `tenant` gets no default: without the rule a set of one tenant may hold a role in another, and the assertion would be violated by construction. `spinajs authz:verify` runs only with an assertions module, so the default applies to an app that has one; the output lists it as `isolated(tenant, except public)` like an own assertion. A grant to everyone (`user:*`) reaches every principal by definition, so the default excuses it: since every RBAC role relation admits `<type>:*`, every role at a tenant would otherwise be a counterexample, and the default could not tell a set that crosses tenants from a grant to everyone. The policy cannot show whether anyone made such a grant inside a tenant either: `never(public, P)` is violated for every permission a role grants. Find grants to `user:*` at tenant scopes among the stored assignments. `public` also matches an anyone term (an ABAC permit to everyone): the default reports each permission one reaches as not decided (`AZV003`) and does not search it. An own `isolated('tenant', …)` replaces the default; list `'public'` in it too, as the default does (`isolated('tenant', { except: ['public', 'role:support@$global'] })`), or every RBAC role is a counterexample.

## Names that are not checked

`AZV006` covers permission names and the type of `isolated`, `AZV005` the holders. These names are not checked yet:

- **A holder that exists but is never the holder of a path**, such as a stored relation that no path reads first: `never` of it answers `holds`, which is true. A role that shares every relation with a role earlier in sort order is the exception: the engines name each relation after its first role only, so `never` of the later role answers `holds` although the role reaches the permission. `rbacToIR` gives each role its own relation, so only a hand-written IR has such a role.
- **Names inside the policy IR itself**, such as a relation or permission that a rewrite names but no type defines, or a permission bound to a type the IR lacks. They are not `AZV006`: the engines drop a path through such a name, so an assertion that depends on it can answer `holds`.
- **The library functions called directly** (`implies`, `onlyVia`, `narrowedImplies`, `reachers`, `accessOf`, `bounded`). Only `verifyAssertion`, `verifyAssertions` and `spinajs authz:verify` check names. Called directly, these functions answer `holds`, `[]` or `never` for an unknown permission, and `bounded` throws. An unknown holder matches nothing: `onlyVia` excepts nothing through it, so it answers `violated` where a path reaches the permission, and `holds` only when the other holders cover every path.
