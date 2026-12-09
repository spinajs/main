# `@spinajs/authz-ir`

The Zanzibar-style policy IR that RBAC, ReBAC, ABAC and ORM relations compile into (Bet 6 lane Z):

- `PolicyIR` types: types with stored or column-derived relations, permission rewrites (computed, tuple-to-userset, union, intersection, exclusion, caveat, priority, opaque), caveats over the core `Condition` AST, permission bindings, combine routes, principal narrowing, and the `$global` root type.
- Relations of kind `resolver` (`{ kind: 'resolver', type, relation }`) are answered by a `RelationResolver` of a resource adapter (the file ACL of `@spinajs/authz-fs`). The evaluator reads them through `TupleSource.read`; a source that cannot read one throws `TupleSourceGap`, so the answer is `unknown`. RBAC declares them for the relations its grants name, as `fallbacks` the merge keeps only where no other fragment defines the name.
- A replay `HistoryContributor` may define `covers(edge, object)` when a row of its store holds on the objects under it.
- A permission that applies to several resource types (`PermissionDef.types`) is bound on each: `PermissionBinding.type` and `relation` name the first, `also` the others (`{ "dir": "perm_fs_read", "file": "perm_fs_read" }`). `boundTypes(binding)` lists them, `relationOn(binding, type)` reads one; the merge combines the votes of each type through that type's route.
- `IRFragmentSource` is the DI token of IR fragments no model contributes, such as the scope chain of a resource adapter's refs: register a subclass with `@Injectable(IRFragmentSource)` and `compileDomainPolicy` of `@spinajs/authz-orm` merges its `fragment()` into the hashed policy, ordered by `model` with the ORM fragments.
- `canonicalize(ir)` and `policyHash(ir)`: stable JSON and its SHA-256.
- `POLICY_IR_SCHEMA`: JSON Schema (draft 2020-12) of the structure.
- `validateIR(ir)`: reference checks `IR001`-`IR005`.
- `writeOpenFga(ir)` and `readOpenFga(dsl)`: the IR as an OpenFGA 1.1 model and back. `test/fixtures/impact-3-3.ir.json` is the reference IR of the example policy of the Bet 6 impact summary (§3.3): what `rbacToIR`, `abacToIR` and the ORM scope chain emit for that config. `test/fixtures/impact-3-3.fga` is `writeOpenFga` of that file, rewritten by `UPDATE_GOLDEN=1 npm test`. The JSON file is rewritten by `UPDATE_GOLDEN=1` on `test/impact-golden.test.ts` of `@spinajs/authz-testing`, the one package that can import all three compilers; run it before the `.fga` one. They are not that section's text: tuple-to-userset is written `x from parent`, a permission with relation grants is named `rbac_<permission>`, and `can_<permission>` exists on every type of the scope chain. An RBAC role is the relation `role__<role>` (`roleRelation` of `@spinajs/authz-rbac`), so it never meets a relation of another model; `principal.roles` maps each role name to those relations.

`@spinajs/authz` never depends on this package.
