# Compile your app's policy and inspect it

RBAC roles, ABAC policies, ReBAC namespaces and `@AccessResource` columns each live in their own config. Compile them into one policy IR to see, in a single JSON file, which relation grants each permission, where it came from, and which parts no analysis can see. The same file feeds the verifier, the OpenFGA export and the policy hash of decision records.

## When to use

- You want to review what a config change does to access before it ships.
- CI must fail when the committed `authz.ir.json` no longer matches the code.
- You need the input of `spinajs authz:verify` or `spinajs authz:export`.

## What you need

- Packages: `@spinajs/authz-ir`, `@spinajs/authz-orm` (it owns the compile command and `compileDomainPolicy`), `@spinajs/authz`, `@spinajs/di`
- A booting authz domain with its models registered ([Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md)).
- The app's database configuration: the command boots the domain and runs startup migrations first.

## Steps

1. Compile from the terminal. The command writes the canonical IR and prints its policy hash and the opaque parts.

```sh
npx spinajs authz:compile                     # writes authz.ir.json
npx spinajs authz:compile --domain tenants -o policy/tenants.ir.json
```

The output starts with one line per merge conflict and per validation error (a validation error stops the command before it writes), then:

```
wrote /app/authz.ir.json
policyHash <sha-256 hex>
opaque 1: stored:rbac:DbRuleStore
```

2. Commit `authz.ir.json` and check it in CI. `--check` writes nothing and exits with code 1 when the file is missing, invalid or holds a different policy.

```sh
npx spinajs authz:compile --check
```

3. Read the same IR in code, for an admin page or a test. `compileDomainPolicy` does what the command does: it adds the `@AccessResource` relations (`ormToIR()`), the domain's `authz.combine` and its `authz.principals.companions`.

```ts sample
import { AuthzDomains, ROOT_DOMAIN } from '@spinajs/authz';
import { validateIR } from '@spinajs/authz-ir';
import type { PolicyIR } from '@spinajs/authz-ir';
import { compileDomainPolicy } from '@spinajs/authz-orm';
import { DI } from '@spinajs/di';

export async function describePolicy(domain: string = ROOT_DOMAIN): Promise<string[]> {
  const service = await (await DI.resolve(AuthzDomains)).service(domain);
  const { ir, hash, conflicts } = await compileDomainPolicy(domain, service, { stored: 'opaque' });

  const lines = [`policy ${hash}`];
  for (const c of conflicts) lines.push(`conflict ${c.path}: ${c.message}`);
  for (const d of validateIR(ir)) lines.push(`invalid ${d.code} ${d.path}: ${d.message}`);
  for (const [permission, b] of Object.entries(ir.permissions)) {
    lines.push(`${permission} -> ${b.type}#${b.relation} (${b.source.origin})${b.list ? ' list' : ''}`);
  }
  for (const o of ir.opaque) lines.push(`opaque ${o.kind}: ${o.name}`);
  return lines;
}

/** Where each stored relation of a type reads its data: a tuple table, a column, the scope chain, a resolver or the object itself. */
export function relationSources(ir: PolicyIR, type: string): string[] {
  const def = ir.types[type];
  if (def === undefined) return [`${type}: not in the policy`];
  return Object.entries(def.relations).map(([name, rel]) => {
    const s = rel.source;
    const from = s.kind === 'tuples' ? `store ${s.store}` : s.kind === 'column' ? `column ${s.model}.${s.column}` : s.kind === 'ancestor' ? `scope chain via ${s.via}` : s.kind === 'resolver' ? 'a relation resolver' : 'the object itself';
    return `${type}#${name} [${rel.allowed.map((a) => (typeof a === 'string' ? a : `${a.type} with ${a.caveat}`)).join(', ')}] from ${from}`;
  });
}
```

For an RBAC app with an `invoice` resource under `project`, the lines read like `invoice:read -> invoice#can_invoice_read (config:authz.rbac.roles) list` and `invoice#parent [project] from column Invoice.project_id`. A permission that several models vote on, or that something denies, is bound to a combined relation `perm_<permission>` instead.

## How it works

```mermaid
flowchart LR
  rbac[RBAC roles] --> frag[IR fragments]
  abac[ABAC policies] --> frag
  rebac[ReBAC namespaces] --> frag
  orm["@AccessResource columns"] --> frag
  frag --> merge[mergeFragments + authz.combine]
  merge --> ir[authz.ir.json]
  ir --> verify[authz:verify]
  ir --> fga[authz:export]
  ir --> hash[policy hash]
```

- Each model compiles its own part through the optional `toIR(ctx)` of `AuthorizationModel`; `@spinajs/authz-orm` adds one fragment per `@AccessResource` class. The fragments are merged into one `PolicyIR`, and each permission's permit and deny relations are combined by the route `authz.combine` gives its type ([Compiling models](../02-compiling-models.md)).
- A model without `toIR` contributes nothing and is listed in `opaque` as `{ kind: 'model', name }`. So are custom combinators, condition functions and RBAC rules.
- With `stored: 'opaque'` (the default) policy held in database stores becomes a `stored:<model>:<store>` placeholder, so the hash covers the config policy only and is the same on every node ([Policy versions](../../authz-orm/09-policy-versions.md)).
- `policyHash(ir)` is the SHA-256 of `canonicalize(ir)`: keys and set operands are sorted. The order of the domain's models can still move it ([Canonical form](../01-the-ir.md#canonical-form-and-policy-hash)). The command and `compileDomainPolicy` return it as `hash`.
- The command runs `validateIR` and writes nothing when it reports a diagnostic (`IR001`-`IR005`, [Validation](../01-the-ir.md#validation)).

## Variations

- **The effective policy.** `authz:compile --live`, or `stored: 'include'` in code, compiles the ABAC policies held in database stores too. Its hash is not a policy version.
- **Backfill a policy version.** `authz:compile --record` also stores the IR in `authz_policy_version`, as a booting app with a decision log does. It is refused with `--live` and with `--check`.
- **Prove properties of it.** Feed the file to `npx spinajs authz:verify --ir authz.ir.json --assertions authz.assertions.js` ([`@spinajs/authz-verify`](../../authz-verify/README.md)).
- **Compare two versions.** `permissionDiff` of `@spinajs/authz-verify` lists what the head policy allows that the base did not ([Comparing two policies](../../authz-verify/04-permission-diff.md)).

## Pitfalls

- **A JSON file from disk is not checked by `validateIR` alone.** `validateIR` expects schema-valid input and can throw on anything else. Read the file with `parsePolicyIR(text)`, which refuses a wrong top level, then call `validateIR` inside a `try`; validate untrusted files against `POLICY_IR_SCHEMA` (JSON Schema 2020-12) for a full structural check.
- **Opaque parts weaken every verdict.** A custom model without `toIR` makes the verifier answer `depends on opaque` (`AZV003`). Give your models a `toIR` ([Make your own model visible to analysis](03-describe-your-own-model.md)).
- **Admin edits do not move the hash.** A role or policy written through `AuthzAdmin` into a database store is a placeholder in the config IR; those edits reach the changelog instead.
- **`--check` boots the app.** The CI job needs the database configuration, and the command runs startup migrations.

## See also

- [The IR](../01-the-ir.md)
- [Compiling models](../02-compiling-models.md)
- [Policy versions](../../authz-orm/09-policy-versions.md#spinajs-authzcompile)
- [Check and explain a decision against the IR](02-check-and-explain-a-decision.md)
