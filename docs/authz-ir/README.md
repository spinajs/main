# `@spinajs/authz-ir`

The policy IR is one JSON form of an app's whole authorization policy: the RBAC roles, ABAC policies, ReBAC namespaces and ORM column relations of a domain, compiled into a Zanzibar-style set of types, relations and rewrites. It is a compile target and a reference semantics, not a new way to write policy: every model keeps its own configuration, and each compiles its part of the IR.

What reads it:

- the verifier, [`@spinajs/authz-verify`](../authz-verify/README.md), which proves or refutes assertions over it;
- the reference evaluator, which answers a check from the IR and a set of tuples, and is the oracle the engine, decision replay and the verifier are compared with;
- the policy hash of a decision record, the SHA-256 of the canonical IR ([Policy versions](../authz-orm/09-policy-versions.md));
- the OpenFGA export and import.

`@spinajs/authz` never depends on this package. A model that compiles to the IR implements the optional `toIR(ctx)` of `AuthorizationModel`; a model without it is listed as opaque.

```sh
npm install @spinajs/authz-ir
npx spinajs authz:compile          # @spinajs/authz-orm: writes authz.ir.json
```

## Pages

| Page | What it covers |
| --- | --- |
| [The IR](01-the-ir.md) | `PolicyIR` field by field, relation sources, every rewrite, the `$global` root type, the canonical form, the policy hash and `validateIR`. |
| [Compiling models](02-compiling-models.md) | `toIR`, what RBAC, ABAC, ReBAC and the ORM compile to, merging fragments, combining algorithms, principal narrowing, compiling a domain. |
| [The reference evaluator](03-reference-evaluator.md) | `IREvaluator`: `check`, `expand`, `listObjects`, `listSubjects`, three-valued answers, caveats and limits. |
| [OpenFGA](04-openfga.md) | `authz:export` and `authz:import`, what rides in `# spina:` comments, `defineAuthzSchema`. |

Task-first guides with working code: [Recipes](recipes/README.md).

## Related

- [`@spinajs/authz-verify`](../authz-verify/README.md): assertions over the IR.
- [Writing a model](../authz/08-writing-a-model.md#the-contract): the `toIR` member of a model.
- [Policy versions](../authz-orm/09-policy-versions.md): the policy hash at boot and `spinajs authz:compile`.
