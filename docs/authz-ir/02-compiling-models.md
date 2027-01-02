# Compiling models

Each model of a domain compiles its own part of the policy, an `IRFragment`, and the fragments are merged into one `PolicyIR`. A model takes part through the optional `toIR(ctx)` of `AuthorizationModel` ([Writing a model](../authz/08-writing-a-model.md#policy-ir)); a model without it is listed in `opaque` as `{ kind: 'model', name }` and contributes nothing: the reference evaluator answers as if it abstained, and every verifier verdict carries the warning `depends on opaque` (`AZV003`), while an exact `holds` still reads `holds`.

## `toIR(ctx)`

`toIR(ctx: IRCompileContext): IRFragment` returns the model's types, permission bindings (`permit` and `deny` relations per permission, on `type` and on each type in `also`), caveats, `defaults` (relations and permissions every type but `$global` gets when no fragment defines the name), `fallbacks` (relations its rewrites read, added to a type only when no fragment defines the name there), the roles it holds and its own opaque parts. `IRCompileContext` carries:

| Field | Meaning |
| --- | --- |
| `config(path, default)` | Reads `authz.<model name>.<path>`, as at init. |
| `permissions` | The domain's permission registry. |
| `stored` | `'include'` (default) compiles the policy the model loaded from database stores; `'opaque'` puts a `stored:<model>:<store>` term in its place, as the policy hash requires. A model of your own builds that name with `storedPolicyName(model, store)`. |
| `pending` | Admin commands to compile as if they had committed ([Compiling pending admin commands](../authz/08-writing-a-model.md#compiling-pending-admin-commands)). |

## What each model compiles to

| Source | Compiles to |
| --- | --- |
| RBAC | Each role is the stored relation `role__<role>` of the types it can be assigned at, backed by the assignment table: its `scopeTypes`, or every type for a role that lists none, since the engine lets such a role be held at any node. A role with several scope types is read at each of them. Each permission `P` gets `can_P` on every type: the roles that grant it plainly at that node, or the parent's `can_P`. A grant with `relation` is `role ∩ relation` on the resource type; deny roles are the deny side. A `subjectSet` role, and a role that holds one in its closure, keeps `role__<role>` as the stored relation alone, so the members of a set `<type>#role__<role>` hold it at exactly the set's scope, as the engine reads a set; what its relation-restricted grants need from above is the permission `rbac_held_<role>`. Sets of a `subjectSet` role without `scopeTypes` are opaque. Every role relation admits `<type>:*` for each principal type, as the engine honours an assignment to `user:*`, states `authz.rbac.setsWithin` when it admits subject sets, and carries `companionsHold`. The relation of a restricted grant is a fallback with the source `resolver`, unless another fragment defines it. `on`, `requiresTag`, `grantedAt`, implied roles, ladder resource types and rules are opaque terms; rules are opaque deny terms (`stored:rbac:DbRuleStore` for the database store). |
| ABAC | Each policy is a member of `abac_permit_<P>` (permit) or `abac_deny_<P>` (deny) on each resource type of the permission. The member is `{ intersection: [] }`, "every principal", under the caveat `abac_<id>` when the policy has `principalTypes`, `actorTypes` or a `when`: `actorTypes` join the `when` in the caveat's `expr`, and `principalTypes` go to its own `principalTypes`. A non-global `scope` and an `expiresAt` are opaque terms; the condition functions a `when` calls stay in the caveat and are listed in `opaque` as `condition-function`. With `stored: 'opaque'`, each store that is not a `ConfigPolicyStore` adds `stored:abac:<store>` to every permission. |
| ReBAC | Namespaces map onto types almost one to one: relations are stored tuples of `authz_rebac_tuple`, a conditional subject type is admitted under its caveat, permissions keep their rewrite. |
| `@spinajs/authz-orm` | One fragment per `@AccessResource` class (`orm:<Class>`) with column relations: `@Parent` is `parent` (with several parent columns, `parent_<column>` each plus `parent` read from the ancestor closure), `@Owner` is `owner`, `@Self` is `self`, `@Relation(name)` is `name`. They are read from the row, never from a tuple table. |


## Merging

`mergeFragments(fragments, { models?, combine?, principal? })` returns `{ ir, conflicts }`. A part defined differently by two fragments keeps the first definition and adds a conflict (`<path> is defined differently by two models; the first definition is kept`); a permission bound to several types is combined on each of them, the first in `type` and the rest in `also`. A model named in `models` without a fragment is opaque.

Each permission's permit and deny relations are combined by the route `combine` gives its resource type (the type's entry, else the default), in the route's model order:

| Algorithm | Rewrite |
| --- | --- |
| `deny-overrides` | `exclusion(∪ permit, ∪ deny)` |
| `permit-overrides` | `∪ exclusion(permit_m, deny_m)` over the models |
| `first-applicable` | A `priority` chain where each model's deny comes before its permit |
| a custom combinator | `{ opaque: 'combinator <name>' }` |

The combined rewrite lands in `perm_<P>` on the resource type, unless it is a single `computed` relation, which the binding then names directly.

## Principal narrowing

The IR records the narrowing every check goes through: `allowed(p, perm, r) = perm(p, r) ∧ ceiling(p, perm, r) ∧ delegation(p, perm, r)`. `principal.ceiling` and `principal.delegation` say whether a ceiling and `onBehalfOf` apply (both default true), `ancestry` is the tupleset a ceiling's `resources` walk up, and `roles` lets `ceiling.roles` drop the relations of other roles. `companions: 'refuse'` records `authz.principals.companions: 'refuse'` when the caller passes `principal: { companions: 'refuse' }` to `mergeFragments`, `compileModels` or `compilePolicy`; `compileDomainPolicy`, and so `spinajs authz:compile`, passes the domain's value.

The reference evaluator applies the narrowing. The verifier's assertions are about principals without a ceiling or delegation, except `implies(..., { narrowed: true })` ([Engines and verdicts](../authz-verify/02-engines-and-verdicts.md#narrowed-principals)).

## Compiling a domain

`spinajs authz:compile` of `@spinajs/authz-orm` compiles the models of a domain into `authz.ir.json`: the config policy, with database-held policy as `stored:<model>:<store>` placeholders; `--live` includes it ([`spinajs authz:compile`](../authz-orm/09-policy-versions.md#spinajs-authzcompile)).

In code, `compileDomainPolicy(domain, service, { stored })` of `@spinajs/authz-orm` does the same: it adds `ormToIR()`, the domain's `authz.combine` and `authz.principals.companions`, and returns `{ ir, canonical, hash, conflicts }`. It also merges the fragment of every class registered as `IRFragmentSource`: a package uses it for relations that belong to no model, such as the folder chain of `@spinajs/authz-fs`.

```ts
import { AuthzDomains } from '@spinajs/authz';
import { compileDomainPolicy } from '@spinajs/authz-orm';
import { DI } from '@spinajs/di';

const service = await (await DI.resolve(AuthzDomains)).service('default');
const { ir, hash, conflicts } = await compileDomainPolicy('default', service, { stored: 'opaque' });
```

The lower-level calls of `@spinajs/authz-ir` are `compilePolicy(service, { combine, extra, stored, principal })`, and below it `compileModels(models, context, extra, options)`, which calls each model's `toIR` and merges the fragments.

## Related

- [The IR](01-the-ir.md): the fields the fragments fill.
- [Policy versions](../authz-orm/09-policy-versions.md): what the policy hash covers.
- [`@spinajs/authz-verify`](../authz-verify/README.md): what can be proved about the result.
