# Move a policy to and from OpenFGA

The policy IR follows the Zanzibar model that OpenFGA uses, so a compiled policy can be written as an OpenFGA model (DSL schema 1.1), and an OpenFGA model can become an `authz.rebac` config. Export to review the policy with OpenFGA tools or run it on an OpenFGA server; import to start a ReBAC configuration from a model you already have.

## When to use

- You want to read or share the app's whole policy in the OpenFGA DSL.
- A team already has an OpenFGA authorization model and moves to SpinaJS ReBAC.
- You want the ReBAC config typed, so a misspelt relation is a compile error.

## What you need

- Packages: `@spinajs/authz-ir`, `@spinajs/cli` (the `authz:export` and `authz:import` commands)
- For export: a compiled `authz.ir.json` ([Compile your app's policy and inspect it](01-compile-and-inspect-your-policy.md)).
- For import: `@spinajs/authz-rebac` set up in the app ([`@spinajs/authz-rebac`](../../authz-rebac/README.md)).

## Steps

1. Export from the terminal. Every part OpenFGA cannot hold exactly is printed on stderr as `authz:export: <what>`; `--strict` fails on the first one instead.

```sh
npx spinajs authz:compile
npx spinajs authz:export --ir authz.ir.json -o model.fga
npx spinajs authz:export --strict          # to stdout, fails on a lossy part
```

2. Or export in code, and check that the file reads back to the same policy:

```ts sample
import { readFile, writeFile } from 'node:fs/promises';
import { policyHash, readOpenFga, writeOpenFga } from '@spinajs/authz-ir';
import type { PolicyIR } from '@spinajs/authz-ir';

export async function exportToOpenFga(irFile: string, out: string): Promise<{ warnings: string[]; restores: boolean }> {
  const ir = JSON.parse(await readFile(irFile, 'utf8')) as PolicyIR;
  const { dsl, warnings } = writeOpenFga(ir);
  await writeFile(out, dsl);
  return { warnings, restores: policyHash(readOpenFga(dsl)) === policyHash(ir) };
}
```

For the invoice policy of [Check and explain a decision against the IR](02-check-and-explain-a-decision.md), the model reads:

```
model
  schema 1.1

type invoice
  relations
    define approve: [user] # spina:rewrite {"rewrite":{"caveat":"under_limit","of":{"tupleToUserset":{"computed":"manager","tupleset":"parent"}}}}
    define parent: [project] # spina:column {"column":"project_id","model":"Invoice"}
    define view: view from parent
type project
  relations
    define manager: [user]
    define view: viewer or manager
    define viewer: [user, team#member]
...
```

with one warning: `invoice#approve: caveat under_limit on a rewrite (OpenFGA conditions sit on type restrictions)`.

3. Import an OpenFGA model as an `authz.rebac` config fragment. What ReBAC cannot hold is printed on stderr as `authz:import: <problem>` and left out.

```sh
npx spinajs authz:import model.fga -o authz.rebac.json
```

The file holds `{ "authz": { "rebac": { namespaces, permissions, caveats? } } }`. A model written by hand carries no SpinaJS permission names, so `permissions` is empty: map each permission to `<namespace>#<relation or permission>` yourself.

4. Type the result with `defineAuthzSchema`. The value is the plain `namespaces` and `permissions` config; a misspelt relation or permission is a type error.

```ts sample
import { defineAuthzSchema } from '@spinajs/authz-ir';

export const schema = defineAuthzSchema(
  {
    user: {},
    team: { relations: { member: ['user', 'team#member'] } },
    folder: {
      relations: { owner: ['user'], viewer: ['user', 'team#member'] },
      permissions: { view: { union: ['viewer', 'owner'] } },
    },
    document: {
      relations: { parent: ['folder'], editor: ['user'], blocked: ['user'] },
      // 'parent->veiw' or 'bloked' here would not compile.
      permissions: { edit: 'editor', view: { exclusion: { base: { union: ['editor', 'parent->view'] }, subtract: 'blocked' } } },
    },
  },
  { permissions: { 'document:read': 'document#view', 'document:update': 'document#edit' } },
);

export default {
  authz: {
    rebac: { namespaces: schema.namespaces, permissions: schema.permissions },
  },
};
```

## How it works

- `writeOpenFga(ir, { strict?, subjectType? })` returns `{ dsl, warnings }`. What OpenFGA has no syntax for rides in `# spina:` comments: column and scope-chain relations, the `$global` type (written `global`), permission bindings, `combine`, principal narrowing and each caveat's own JSON ([OpenFGA](../04-openfga.md)). That is why `readOpenFga` restores the IR, warnings included.
- A warning means an OpenFGA server would compute something else for that relation: an opaque term, a non-empty `priority` chain, a caveat on a rewrite, a caveat with `principalTypes`, or a condition CEL cannot express. The rewrite is kept in a comment behind a stand-in type restriction (`[user]` above), whose `subjectType` defaults to `user`.
- `readOpenFga(dsl)` reads types, `[...]` type restrictions, `x from y`, `or`, `and`, `but not` and the comments, and throws `OpenFgaParseError` on input it cannot read.
- `irToRebacConfig(ir)` turns the IR into `{ namespaces, permissions, caveats, problems }`. ReBAC has no wildcards, `priority` chains, rewrite caveats or opaque rewrites, and its caveats read only `env.*` and `principal.*`: such parts go to `problems` and are left out, never kept in a form that grants more.

## Variations

- **Import in code.** `const { namespaces, permissions, caveats, problems } = irToRebacConfig(readOpenFga(dsl));` gives the same config the command writes; fail a script when `problems` is not empty, as `authz:import --strict` does.
- **Conditions.** A caveat on a type restriction (`'user with office_hours'` in ReBAC) exports as an OpenFGA `condition`. The IR does not read CEL, so `readOpenFga` refuses a `condition` that has no `# spina:caveat` comment next to it; write such caveats in `authz.rebac.caveats` ([Conditional tuples](../../authz-rebac/06-conditional-tuples.md)).
- **Another principal type.** `writeOpenFga(ir, { subjectType: 'account' })` when your principals are not `user`.

## Pitfalls

- **Column relations have no tuples on an OpenFGA server.** `parent` read from `Invoice.project_id` exports as `define parent: [project]`; a server answers only once you write those tuples there.
- **Public wildcards do not import.** `viewer: [user, user:*]` loses `user:*` with the problem `ReBAC holds no wildcard subject "user:*"`.
- **Check `problems` and the permission map.** When a permission's relation is left out (a caveat on a rewrite, for example), look at the generated `permissions` before you load the file: a permission may still name `<namespace>#<relation>` that the namespaces no longer define, and ReBAC refuses that at boot ([Namespaces](../../authz-rebac/02-namespaces.md#boot-checks)).

## See also

- [OpenFGA](../04-openfga.md)
- [Namespaces](../../authz-rebac/02-namespaces.md)
- [The IR](../01-the-ir.md)
- [`@spinajs/authz-verify`](../../authz-verify/README.md): prove properties of the policy before you export it
