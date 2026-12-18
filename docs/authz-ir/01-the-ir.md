# The IR

A `PolicyIR` is plain JSON. Its types and rewrites follow Zanzibar and OpenFGA: an object has stored relations (who holds what on it) and computed permissions (rewrites over relations); a request asks whether a principal is in the permission relation bound to a permission name.

## `PolicyIR`

| Field | Holds |
| --- | --- |
| `version` | `1`. |
| `types` | Type name to `{ relations, permissions }`: stored or column-derived relations, and computed permissions (rewrites). A name in both maps keeps its stored tuples, which the rewrite reads through `{ this: true }`. |
| `permissions` | Permission name (`invoice:read`) to its binding: `type`, the `relation` that grants it, `list`, optional `fields` and the `source` it was compiled from (`config:authz.rbac.roles.clerk`, `model:rbac`, `decorator:Invoice.project_id`). |
| `caveats` | Caveat name to `{ params, expr }`: `expr` is a core `Condition`, `params` types each attribute path it reads (`'resource.status': 'string'`); types are `string`, `int`, `double`, `bool`, `timestamp`, `ipaddress`, `list<string>`. |
| `combine` | `authz.combine`: a `default` entry and per-type entries, each an algorithm (`deny-overrides`, `permit-overrides`, `first-applicable`, or `{ opaque }` for a custom combinator) and the voting models in order. |
| `principal` | The narrowing every check goes through: `ceiling`, `delegation`, the `ancestry` tupleset a ceiling's resources walk up (`parent`), `roles` (role name to the stored relations that hold it), and `companions: 'refuse'` when the compiler was told that the domain refuses principals with companions (`PrincipalOptions.companions`). |
| `opaque` | What the IR cannot see: models without `toIR`, custom combinators, condition functions, native filters and opaque rewrites, each `{ kind, name, source? }`. |

## Relations

A relation lists the subject types it admits in `allowed`: `'user'`, a subject set `'group#member'`, the public wildcard `'user:*'`, or one of them only under a caveat, `{ type: 'user:*', caveat: 'status_is_frozen' }`. Its `source` says where its tuples come from:

| `source.kind` | Tuples come from |
| --- | --- |
| `tuples` | A tuple store named by `store`: `authz_rebac_tuple`, the RBAC assignment table, a membership closure. |
| `column` | A column of the row: `{ model, column, typeColumn? }`, such as `Invoice.project_id` for `parent`. It holds one object, never a subject set. |
| `ancestor` | The scope chain a `ResourceAdapter` resolves (`via` names what resolves it: `orm` for the ancestor closure, `$global` for the root link). |
| `self` | The object itself: the principal is the object. |

`setsWithin: ['tenant']` on a relation keeps the subject sets on it inside the objects of those types ([Subject sets kept inside an object](../authz-verify/02-engines-and-verdicts.md#subject-sets-kept-inside-an-object)).

## Rewrites

| Rewrite | Holds for |
| --- | --- |
| `{ this: true }` | The relation's own stored tuples. |
| `{ computed: R }` | Whoever holds relation or permission `R` on the same object. |
| `{ tupleToUserset: { tupleset, computed } }` | Whoever holds `computed` on an object the `tupleset` relation points at (`parent->view`). |
| `{ union: [...] }` | Any operand. |
| `{ intersection: [...] }` | Every operand. An empty intersection holds for every principal. |
| `{ exclusion: { base, subtract } }` | `base` and not `subtract`. |
| `{ caveat: C, of: R }` | `R`, where caveat `C` holds on the request (an ABAC `when`). |
| `{ priority: [{ when, then }] }` | The first entry whose `when` holds decides, `permit` or `deny`. An empty list holds for no principal. |
| `{ opaque: name }` | Something the IR cannot express; every answer through it is `unknown`. |

## The `$global` type

Every IR has the root type `$global` with one object, `$global:$global`. A role assigned without a scope is a stored relation of that object, and each type reads it through its `parent` chain, which ends at `$global`.

## Canonical form and policy hash

`canonicalize(ir)` is the stable JSON of the IR: object keys sorted, `undefined` properties dropped, and the operands of `union` and `intersection`, the `allowed` lists, `setsWithin` and `opaque` sorted. `priority` entries, condition lists and combine model lists keep their order, since it is meaningful. `policyHash(ir)` is the SHA-256 hex of `canonicalize(ir)`, so the order in which models and fragments were merged does not move it.

## Validation

`POLICY_IR_SCHEMA` is the JSON Schema of the IR. `validateIR(ir)` runs the reference and type checks the schema cannot express on schema-valid input and returns `IRDiagnostic[]` (`{ code, path, message }`, `path` a dotted location such as `types.doc.permissions.view`):

| Code | Meaning |
| --- | --- |
| `IR001` | A rewrite names a relation the type does not have (`computed`, `this` without a relation of that name, a `tupleset` or the relation the tupleset's targets lack). |
| `IR002` | A subject type is not allowed: a subject set naming no relation, a wildcard subject set, a subject set on a column relation, a tupleset that admits no object type. |
| `IR003` | A rewrite cycle of `computed` steps with no stored base, which no data can ever satisfy. |
| `IR004` | A caveat problem: an unknown caveat, a condition that does not compile, an attribute it reads that is not a parameter. `validateCaveats` runs this check alone. |
| `IR005` | A permission is bound to a relation that does not exist. |

`spinajs authz:compile` refuses to write an IR with a diagnostic.

`parsePolicyIR(text)` reads an IR file back: it returns the parsed JSON when its top level is that of `PolicyIR` (exactly its keys, `version: 1`, a known combine algorithm, a principal section of the schema), and `undefined` otherwise. It throws the `SyntaxError` of `JSON.parse` on text that is not JSON. Below the top level it checks nothing, so call `validateIR` next: on a malformed type or binding `validateIR` throws instead of reporting. `spinajs build`, `authz:compile --check` and the compliance access matrix read IR files this way.

## Related

- [Compiling models](02-compiling-models.md): where each part of the IR comes from.
- [The reference evaluator](03-reference-evaluator.md): what a check over the IR answers.
