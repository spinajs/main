# OpenFGA

The IR can be written as an OpenFGA model (DSL schema 1.1) and read back. Export a policy to run it on an OpenFGA server or to review it with OpenFGA tools; import an OpenFGA model to start a ReBAC configuration from it.

## `spinajs authz:export`

```sh
npx spinajs authz:compile
npx spinajs authz:export --ir authz.ir.json -o model.fga
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--ir <path>` | `authz.ir.json` | The canonical policy IR. |
| `--format <format>` | `openfga` | The only format. |
| `-o, --out <path>` | stdout | The file the model is written to. |
| `--strict` | off | Fail on the first part of the policy that has no exact OpenFGA form. |

`writeOpenFga(ir, { strict?, subjectType? })` does the same in code and returns `{ dsl, warnings }`; `subjectType` is the principal type of stand-in type restrictions (default `user`). What OpenFGA cannot hold rides in `# spina:` comments, so `readOpenFga` restores the IR:

| Comment | Carries |
| --- | --- |
| `# spina:column {...}`, `# spina:ancestor {...}`, `# spina:self {}` | A relation whose tuples are not stored: a column of the row, the scope chain, the object itself. A relation of the default tuple store has no comment. |
| `# spina:tuples {...}`, `# spina:resolver {...}` | A relation of another tuple store, and one a `RelationResolver` answers. |
| `+companions` after one of these | The relation is marked `companionsHold`. |
| `type global # spina:$global` | The `$global` root type: OpenFGA has no `$` in type names. |
| `# spina:rewrite {...}` | A rewrite OpenFGA cannot express, behind a stand-in type restriction. "Never" and "every principal", under a caveat or not, are exact once the matching tuples are written; anything else (an opaque term, a non-empty `priority` chain, a caveat on a rewrite) is lossy: it is warned about, and `--strict` fails on it. |
| `# spina:caveat <name> {...}` | A caveat's own JSON, beside its OpenFGA `condition`. A condition CEL cannot express (a condition function, a pattern operator), or a caveat with `principalTypes`, gets no `condition` block: it is warned about, and `--strict` fails on it. |
| `# spina:implicit` | A type that a relation names and no fragment declares. |
| `# spina:ir {...}`, `# spina:permission <name> {...}` | `combine`, `principal`, `opaque` and the permission bindings. |

Each warning is printed on stderr as `authz:export: <what>`.

## `spinajs authz:import`

```sh
npx spinajs authz:import model.fga -o authz.rebac.json
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--format <format>` | `openfga` | The only format. |
| `-o, --out <path>` | `authz.rebac.json` | The config fragment written: `{ "authz": { "rebac": { namespaces, permissions, caveats? } } }`. |
| `--strict` | off | Fail when a part of the model has no `authz.rebac` form. |

`readOpenFga(dsl)` reads types, relations (`[...]` type restrictions, `x from y`, `or`, `and`, `but not`) and the `# spina:` comments, and throws `OpenFgaParseError` on input it cannot read. A `condition` block without its `# spina:caveat` comment is refused: the IR does not read CEL. `irToRebacConfig(ir)` turns the IR into the `authz.rebac` config and lists in `problems` what ReBAC has no form for and leaves out. Each is printed on stderr as `authz:import: <problem>`:

- a wildcard subject, or a conditional subject whose caveat ReBAC cannot hold;
- a caveat with `principalTypes`, or one that reads more than `env.*` and `principal.*`;
- a `priority` chain, an opaque term, a caveat on a rewrite, a name that is both a relation and a permission;
- a permission that subtracts a relation which lost subject types, since it would grant more than the model;
- the `companionsHold` mark, and every type of a permission after the first.

## `defineAuthzSchema`

A typed `authz.rebac` schema. The value is the plain `namespaces` and `permissions` config, with no new config key, and a misspelt name is a type error:

```ts
import { defineAuthzSchema } from '@spinajs/authz-ir';

export const schema = defineAuthzSchema(
  {
    folder: { relations: { owner: ['user'], viewer: ['user', 'group#member'] }, permissions: { view: { union: ['viewer', 'owner'] } } },
    doc: { relations: { parent: ['folder'], editor: ['user'] }, permissions: { view: { union: ['editor', 'parent->view'] }, edit: 'editor' } },
    group: { relations: { member: ['user'] } },
  },
  { permissions: { 'doc:read': 'doc#view', 'doc:update': 'doc#edit' } },
);

// config: authz: { rebac: { namespaces: schema.namespaces, permissions: schema.permissions } }
```

`'parent->veiw'` (no relation `veiw` on the namespaces `parent` names) and `'doc#raed'` do not compile.

## Related

- [The IR](01-the-ir.md).
- [`@spinajs/authz-rebac`](../authz-rebac/README.md): the namespaces an import produces.
