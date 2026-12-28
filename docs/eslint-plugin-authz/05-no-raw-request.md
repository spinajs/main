# The `no-raw-request` rule

`@spinajs/authz/no-raw-request` reports an http controller that reads its input past route-argument validation: a `@Req()` or `@Res()` parameter, or a call to `bodyField()`. Rule type: `problem`. It reads the syntax tree only, so it needs no type information. It is not in `configs.recommended`: turn it on in `rules`, as [Configuration](#configuration) shows.

**Why it matters.** Route arguments (`@Body`, `@Query`, `@Param`, `@Header`, `@Cookie` and the typed arg decorators) are validated against their schema before the action runs. An action that takes the raw request reads input no schema checked, so a missing cap or an unknown field goes through unnoticed.

## How it works

1. **Controller.** A class is a controller when it extends a class whose name ends in `Controller` (`BaseController`, `http.BaseController`, a subclass of your own), or when one of its methods has a route decorator (`@Get`, `@Post`, `@Put`, `@Patch`, `@Del`, `@Head`).
2. **Raw parameter.** Every method parameter of a controller decorated with `@Req` or `@Res` (written `@Req`, `@Req()` or `@ns.Req()`), plus the names in `decorators`, is reported as `rawRequestArg`, naming `Controller.method`.
3. **Raw body read.** Every call to `bodyField(...)` or `x.bodyField(...)`, plus the names in `functions`, anywhere inside a controller class, nested functions included, is reported as `rawBodyRead`.

Helpers outside a controller class, route middlewares and policies are not checked.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `decorators` | `string[]` | `[]` | unique, non-empty names | Parameter decorator names refused next to `Req` and `Res`. |
| `functions` | `string[]` | `[]` | unique, non-empty names | Function names whose calls are refused inside a controller, next to `bodyField`. |

The plugin must be registered in the same config, for example by `configs.recommended`:

```js title="eslint.config.mjs"
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import authz from '@spinajs/eslint-plugin-authz';

export default defineConfig(
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  { ...authz.configs.recommended, files: ['src/**/*.ts'] },
  { files: ['src/**/*.ts'], rules: { '@spinajs/authz/no-raw-request': ['error', { functions: ['readBody'] }] } },
);
```

## Messages

| Message id | Reported on | Text |
| --- | --- | --- |
| `rawRequestArg` | The parameter decorator | `{{controller}}.{{method}} takes the raw request through @{{decorator}}(): declare its inputs with @Body, @Query, @Param, @Header, @Cookie or a typed arg decorator.` |
| `rawBodyRead` | The call | `{{controller}} reads the raw body with {{name}}(): take a validated @Body() DTO instead.` |

## In this repository

The root `eslint.config.mjs` turns the rule on for `packages/{authn,authz}*/src/**/*.ts`. One route keeps `@Req()`, with a disable comment that names the reason:

| Route | Why it takes the request |
| --- | --- |
| `POST /auth/logout` (`AuthnLoginController.logout`, `@spinajs/authn-http`) | The `AuthnLogoutExtension` API takes the request; `@spinajs/authn-oidc` reads the origin from it. |

## Important behaviour

- **Decorators and functions are matched by name.** A renamed import (`import { Req as Request }`) is not seen.
- **Your own route decorators do not make a controller here.** The `routeDecorators` option belongs to `require-access`. A class that has only such routes counts when it extends a class whose name ends in `Controller`.
- **Suppress one parameter** with a reason: `// eslint-disable-next-line @spinajs/authz/no-raw-request -- <why>`. Prefer a typed arg decorator (`@ClientContext()`, `@CurrentPrincipal()`, `@AccessDomain()`) that hands the action the one value it needs.

## Examples

Fails: the action reads a header from the raw request.

```ts
@Get('/')
public list(@Req() req: Request) { // Reports.list takes the raw request through @Req() …
  return new Ok(req.headers['x-report']);
}
```

Passes: the header is a declared, validated argument.

```ts sample
import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Header, Ok } from '@spinajs/http';

@BasePath('reports')
export class Reports extends BaseController {
  @Get('/')
  @Access('report:read')
  public list(@Header('x-report') report: string) {
    return new Ok({ report });
  }
}
```

| Code | Result |
| --- | --- |
| `@Post() login(@Body() body: LoginDto) {}` | Not reported. |
| `@Get() summary(@CurrentPrincipal() p: Principal) {}` | Not reported. |
| `@Get() read(@Req() req: Request) {}` | Reported as `C.read`. |
| `@Post() login() { return bodyField(this.req, 'login'); }` | Reported as a raw body read in `C`. |
| `class Helper { read(@Req() req: Request) {} }` | Not reported: no controller. |

## Related

- [Fix what the authz rules report](recipes/02-fix-what-the-rules-report.md): the fix for each finding.
- [Flat config setup](01-flat-config-setup.md): register the plugin and set rule options.
