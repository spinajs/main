# Assertions

An app states what its policy must guarantee in an assertions module, `authz.assertions.ts` compiled to `authz.assertions.js`. Its default export is `defineAssertions`:

```ts
import { defineAssertions } from '@spinajs/authz-verify';

export default defineAssertions(({ implies, separated, isolated, onlyVia, never }) => [
  implies('invoice:approve', 'invoice:read'),
  separated('invoice:approve', 'invoice:pay'),
  isolated('tenant', { except: ['role:support'] }),
  onlyVia('invoice:approve', ['role:accountant@org']),
  never({ holder: 'public', permission: '*:update' }),
]);
```

## The kinds

| Assertion | Means | Decided by |
| --- | --- | --- |
| `implies(a, b, { narrowed? })` | Whoever may `a` on a resource may `b` on it. `narrowed: true` also covers principals with a ceiling (`AZV004` otherwise). | The exact engine; what it leaves undecided, the bounded engine. |
| `separated(a, b)` | Nobody may both `a` and `b` on the same resource. | The exact engine, then the bounded engine. |
| `isolated(type, { except? })` | A principal whose grants all sit under one object of `type` reaches nothing under another. The `except` holders may cross. | The bounded engine only. |
| `onlyVia(permission, holders)` | Every way to `permission` goes through one of `holders`. | The exact engine, then the bounded engine. |
| `never({ holder, permission })` | `holder` alone never reaches `permission`, a glob such as `*:update`. | The exact engine; a conditional or opaque path goes to the bounded engine. |

`never` takes a permission glob; the other kinds take exact permission names. Names are case-sensitive, as in the permission registry. `verifyAssertions` also adds [default assertions](02-engines-and-verdicts.md#default-assertions).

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

## What a relation or role holder covers

The same name covers less in a list of allowed holders than in `never`:

| Where | `tenant#member` or `role:member` covers |
| --- | --- |
| `never` | Every member of the relation: named members, public members, and members behind a subject set at any depth. |
| `onlyVia` holders, `except` of `isolated` | Named members, directly or behind a subject set that can hold no public member. Public grants on the relation need `public` or `public:tenant#member` in the list. |

A `never` that the bounded engine decides can report a member who reaches the permission another way. You recognise it by its counterexample: no tuple sits on the holder's relation, the member's tuple sits only on a set which that relation can hold. Check that counterexample by hand.

## What `isolated` leaves out

`isolated(type)` speaks only about principals whose grants all sit under one object of `type`. A `holds` says nothing about:

- a global role, or a grant on an object above `type`;
- a grant on a group that lies under no object of `type`;
- a public resource that lies under no object of `type`;
- a principal that is an object of `type` and reaches itself.

Check those with `never` or `onlyVia`, for example `onlyVia('invoice:read', ['role:accountant@org'])`. `isolated` compares two objects of `type`, so with `-k 1` it is not decided.

## Policies for everyone (ABAC)

An ABAC policy compiles to "every principal" (`{ intersection: [] }`), under its caveat when it has targets or a `when`. The verifier calls such a term an anyone term, and its holder is `anyone:<type>#<permission relation>`.

- `public` selects every anyone term, so `never(public, P)` covers them.
- `never(holder, P)` is violated for every holder when an anyone term grants `P` unconditionally: the term needs no holder, so whoever the assertion names reaches `P` through it.
- `onlyVia` and the `except` list of `isolated` answer `unknown` (`AZV003`) when they list an anyone term the exact engine cannot decide: `a listed holder is an anyone term the exact engine cannot decide; the bounded search rules a holder out by its tuples, and an anyone term reads none`.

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

## Names that are not checked

`AZV006` covers permission names and the type of `isolated`, `AZV005` the holders. These names are not checked yet:

- **A holder that exists but is never the holder of a path**, such as a stored relation that no path reads. `never` of it answers `holds`, which is true.
- **Names inside the policy IR itself**, such as a relation that a rewrite names but no type defines. They are not `AZV006`. The verifier lists such a name as the opaque part `undefined <type>#<name>`. An assertion on a permission that reaches it is not decided (`AZV003`), so the command still exits 0 unless you pass `--fail-on warning` or `bounded`.
- **The library functions called directly** (`implies`, `onlyVia`, `narrowedImplies`, `reachers`, `accessOf`, `bounded`). Only `verifyAssertion`, `verifyAssertions` and `spinajs authz:verify` check names. Called directly, these functions answer `holds`, `[]` or `never` for an unknown permission, and `bounded` throws. An unknown holder matches nothing: `onlyVia` excepts nothing through it, so it answers `violated` where a path reaches the permission, and `holds` only when the other holders cover every path.

## Related

- [Engines and verdicts](02-engines-and-verdicts.md): how each kind is decided, and what is not.
- [The command](03-cli.md): running the assertions in CI.
