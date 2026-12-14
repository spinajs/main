# Preview how 2.x grants become 3.0 roles

Before you run the converter on the whole app, you can feed it one `rbac.grants` block and see the 3.0 roles, permissions and relations it produces, or the refusals it raises. It runs in memory, loads no config file and needs no database, so it fits a quick script or a unit test while you clean up the 2.x grants.

## When to use

- You rename resources or move attribute lists in the 2.x config and want to see the 3.0 result after each change.
- You want to know which `:own` grants turn into relations `owner`, `self` or a scope name before you touch the models.
- The full run refuses the config and you want to try fixes on the grants alone.

## What you need

- Packages: `@spinajs/authz-convert`
- The 2.x `rbac.grants` block of the app, copied or imported from its compiled config.

## Steps

1. Create a `Findings` for the layer and call `convertGrants(rbac, { selfResources }, findings)`. `selfResources` lists the resources whose `:own` means the caller's own account; `DEFAULT_SELF_RESOURCES` is `['user']`, the command's default.
2. Check `findings.problems`. `convertGrants()` never throws: it records each refusal there, and the full run would stop on any of them.
3. Read the result: `roles` (role name to 3.0 definition), `permissions` (each permission the grants use, and whether a grant on it carries fields) and `relations` (resource to the relations its `:own` grants use).

```ts sample
import { DEFAULT_SELF_RESOURCES, Findings, convertGrants } from '@spinajs/authz-convert';

export function previewGrants(): void {
  const findings = new Findings('common');
  const result = convertGrants(
    {
      grants: {
        customer: {
          Order: { 'read:own': ['*'], 'create:own': ['*'] },
          user: { 'read:own': ['*', '!Password'], 'update:own': ['Email', 'Name'] },
          Product: { 'read:any': ['*'] },
        },
        'partner.backoffice': {
          $extend: ['customer'],
          Campaign: { 'read:own': ['scope:partner'], 'update:own': ['scope:partner'] },
          Report: { 'read:any': ['*', '!Margin'] },
        },
      },
    },
    { selfResources: DEFAULT_SELF_RESOURCES },
    findings,
  );

  if (findings.problems.length > 0) throw new Error(findings.problems.join('\n'));
  console.log(JSON.stringify(Object.fromEntries(result.roles), null, 2));
  console.log([...result.permissions].map(([p, d]) => `${p}${d.fields ? ' (fields)' : ''}`).join(', '));
  for (const [resource, relations] of result.relations) console.log(`${resource}: ${[...relations].join(', ')}`);
  for (const f of findings.list) console.log(`${f.severity} ${f.code} ${f.path ?? ''}`);
}
```

The roles it prints:

```json
{
  "customer": {
    "grants": [
      { "permission": "Order:create", "relation": "owner" },
      { "permission": "Order:read", "relation": "owner" },
      { "permission": "user:read", "relation": "self", "fields": { "read": ["*", "!Password"] } },
      { "permission": "user:update", "relation": "self", "fields": { "write": ["Email", "Name"] } },
      "Product:read"
    ]
  },
  "partner.backoffice": {
    "grants": [
      { "permission": "Campaign:read", "relation": "partner" },
      { "permission": "Campaign:update", "relation": "partner" },
      { "permission": "Report:read", "fields": { "read": ["*", "!Margin"] } }
    ],
    "extends": ["customer"]
  }
}
```

The relations are `Order: owner`, `user: self` and `Campaign: partner`, and `findings.list` holds two `self-relation` warnings, one per `:own` grant on `user`.

4. Fix what it refuses in the 2.x config, then run the full conversion ([Convert a 2.x app's `rbac` config to 3.0 config files](01-convert-an-app-config.md)). Two common refusals, as `findings.problems` reports them:

```text
[common] rbac.grants.partner["ArrowClient:yourscreen"]: resource 'ArrowClient:yourscreen' is not a valid 3.0 permission resource ([A-Za-z][A-Za-z0-9_.-]*); rename it in 2.x first
[common] rbac.grants.partner.Campaign["read:any"]: a scope token on an :any grant; 2.x ignores it and grants every row. Drop the token, or make the grant :own if the scope was meant
```

## How it works

- Each 2.x action key becomes one grant per verb: `read:any` with `['*']` gives the plain string `'Product:read'`, an attribute list gives `fields.read` (read) or `fields.write` (create, update), `read:own` gives a relation. The converter never collapses the four verbs into `X:*`. The full rule table is in [Grant and role conversion](../04-grant-and-role-conversion.md#grant-rules).
- `:own` becomes relation `owner`, or `self` for a resource in `selfResources`. A `scope:x` token becomes relation `x`; 3.0 has no query form for an app scope, so the full run asks for roles on each row and a `RelationResolver` (`scope-relation`).
- `$extend` becomes `extends`. `rbac.roles` entries in the same block add descriptions and grant-less roles.
- In the full run, `convertLayers()` calls `convertGrants()` once per layer, adds the `authz.permissions` entries, and runs the checks that need the whole config (`analyze()`).

## Variations

- **Preview a whole config with env layers.** Build a `ConfigLayers` object by hand and pass it to `convertLayers()`. It returns the same `files`, `findings` and `exitCode` as `convert()`, without loading files:

```ts sample
import { convertLayers, mergeLayers } from '@spinajs/authz-convert';
import type { ConfigLayers } from '@spinajs/authz-convert';

export function previewWithEnvs(): void {
  const common = { rbac: { defaultRole: 'customer', grants: { customer: { Order: { 'read:own': ['*'] } } } } };
  const prod = { rbac: { password: { blockAfterAttempts: 5 } } };
  const layers: ConfigLayers = {
    common,
    envs: new Map([['prod', prod]]),
    files: [],
    skipped: [],
    computed: new Map(),
    envReaders: [],
    probeErrors: [],
    view: (env) => (env === 'prod' ? mergeLayers(common, prod) : mergeLayers(common)),
  };
  const result = convertLayers(layers, {});
  for (const file of result.files) console.log(`--- ${file.name}\n${file.content}`);
}
```

It writes `authz-generated.ts` with the `customer` role and `authz.rbac.defaultRoles: ['customer']`, `authn-generated.ts` with the local password strategy, `authn-generated.prod.ts` with the login back-off that replaces `blockAfterAttempts`, and `authz-warnings.md`.

- **Pin the conversion in a test.** Import the 2.x grants from the compiled config module and assert on `result.roles`, so a later change to the 2.x grants that would convert differently fails the test.

## Pitfalls

- **Taking `convertGrants()` alone as the verdict.** It sees one layer. The refusal of an attribute list split over a common and an env file, the `env-array` items and every `analyze()` finding (package defaults, `--db` and `--src` checks) come only from `convertLayers()` or `convert()`.
- **Reading the result without checking `problems`.** The result of a block with refusals is incomplete; the full run would write nothing for it.
- **Keeping `user` in `selfResources` when the app had its own `@OrmPermission` policy for `user`.** 2.x ran that policy for `:own`; relation `self` ignores it. The `self-relation` warning says so. Pass `selfResources` without `user` to get relation `owner` instead.

## See also

- [Grant and role conversion](../04-grant-and-role-conversion.md)
- [Library API](../06-library-api.md#building-blocks)
- [Migration guide, section 4.5](../../authz/migration-guide.md#45-why-four-grants-and-never-x): why four grants and never `X:*`.
- [authz recipes](../../authz/recipes/README.md): what the 3.0 roles, relations and field lists do at run time.
