# Tune a rule or suppress one finding

Teach the rules about your own decorators and compiled models, switch a rule off where it does not apply, and silence a single finding with a reason the next reader can check. Each option below is matched against the rule's schema: an unknown key fails the config.

## When to use

- You wrap `@Access` in a decorator of your own, and `require-access` reports every route that uses it.
- Your models come from a built package, and `require-accessible` does not see them as access resources.
- One query or route is correct, but the rule cannot see why.

## What you need

- Packages: `@spinajs/eslint-plugin-authz` in `eslint.config.mjs`, as in [Add the authz rules to your ESLint config](01-add-the-rules-to-your-eslint-config.md)

## Steps

1. **Fix before you suppress.** Most findings are real holes. The fixes for each rule are in [Fix what the authz rules report](02-fix-what-the-rules-report.md); a disable comment is for the rest.

2. **Name your guard decorators.** The rules match decorators by name. A wrapper such as this one guards the route at run time, but `require-access` does not know the name `BillingAdmin`:

```ts sample
import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';

export const BillingAdmin = () => Access(['billing:manage', 'billing:admin']);

@BasePath('billing')
export class BillingController extends BaseController {
  @Get('/')
  @BillingAdmin()
  public overview() {
    return new Ok({ due: 0 });
  }
}
```

List it in `guardDecorators`. The built-in names stay; the list adds to them.

```js
// eslint.config.mjs, in an entry after the recommended one
{
  files: ['src/**/*.ts'],
  rules: {
    '@spinajs/authz/require-access': ['error', { guardDecorators: ['BillingAdmin'] }],
    '@spinajs/authz/require-socket-access': ['error', { guardDecorators: ['BillingAdminSocket'] }],
  },
},
```

3. **List the access resources the rule cannot see.** It finds a model by its `@AccessResource` decorator. A model imported from a built package (a `.d.ts`) has lost it, and a model made a resource with `registerAccessResource()` never had one: `Team` and `Group` of `@spinajs/teams`, `JobModel` of `@spinajs/queue` (registered by `@spinajs/authz-queue`). Name such classes, and your own compiled models, in `resources`.

```js
{
  files: ['src/**/*.ts'],
  rules: { '@spinajs/authz/require-accessible': ['error', { resources: ['Team', 'Group', 'JobModel', 'Invoice'] }] },
},
```

4. **Turn a rule off where it does not apply.** Scope it with `files`, so the rest of the app keeps it. SpinaJS does the same for its own test fixtures.

```js
{
  files: ['test/**/*.ts'],
  rules: { '@spinajs/authz/require-access': 'off', '@spinajs/authz/require-socket-access': 'off' },
},
```

5. **Suppress one finding with the reason after `--`.** Put the comment on the line before the reported call or method.

```ts
// Called only from runArchiveJob(), inside authz().runAs(SYSTEM, 'archive', ...)
export async function doneTasks() {
  // eslint-disable-next-line @spinajs/authz/require-accessible -- runs as SYSTEM, see runArchiveJob()
  return await Task.where('status', 'done');
}
```

6. **Fail the build on stale comments.** When the code under a disable comment changes and the rule no longer reports it, ESLint reports `Unused eslint-disable directive`. Make that an error so stale exemptions do not pile up:

```js
{
  linterOptions: { reportUnusedDisableDirectives: 'error' },
},
```

## How it works

| Rule | Option | Adds to |
| --- | --- | --- |
| `require-accessible` | `resources: string[]` | Classes found through `@AccessResource` on the class or a class it extends |
| `require-access` | `guardDecorators: string[]` | `Access`, `Policy`, `AllowAnonymous`, `Public` |
| `require-access` | `routeDecorators: string[]` | `Get`, `Post`, `Put`, `Patch`, `Del`, `Head` |
| `require-socket-access` | `guardDecorators: string[]` | `SocketAccess`, `SocketPolicy`, `SocketPolicyGroup` |
| `no-raw-request` | `decorators: string[]` | `Req`, `Res` |
| `no-raw-request` | `functions: string[]` | `bodyField` |

`require-handler-access` has no options. Every list must hold unique, non-empty strings. Per-rule detail: [`require-accessible`](../02-require-accessible.md#configuration), [`require-access`](../04-require-access.md#configuration), [`no-raw-request`](../05-no-raw-request.md#configuration).

## Variations

- **A raw-body helper of your own.** `['error', { functions: ['readBody'] }]` on `no-raw-request` reports calls to it inside controllers.
- **A route decorator of your own.** `routeDecorators: ['Webhook']` makes `require-access` check methods that carry it.
- **Job checks as errors.** `'@spinajs/authz/require-handler-access': 'error'` turns the warning into a build failure.

## Pitfalls

- **A disable comment silences lint only.** The `authz-orm` run-time guard still throws on that query in the `test` env unless it runs as `SYSTEM`, is a single-object load, or is scoped ([The runtime guard](../../authz-orm/07-runtime-guard.md)).
- **Names match from any module.** A class in `resources` matches by name wherever it comes from, and a `@Public` decorator of another library also silences `require-access`.
- **A renamed import is not seen.** `import { Access as Guard }` makes `@Guard(...)` unknown to `require-access`; add `Guard` to `guardDecorators` or keep the original name.
- **A guard on a base class is not seen.** A subclass route with no guard of its own is reported even when the parent has `@Access`. Repeat the guard; `spinajs doctor` follows inheritance ([spinajs doctor](../../compiler/doctor.md)).
- **The `Cannot redefine plugin` error.** Set options with `rules` alone; adding `plugins: { '@spinajs/authz': authz }` next to `configs.recommended` throws.

## See also

- [Flat config setup](../01-flat-config-setup.md)
- [The `require-accessible` rule](../02-require-accessible.md#suppressing-the-rule)
- [Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md) in authz recipes
