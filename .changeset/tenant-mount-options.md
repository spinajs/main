---
"@spinajs/manifest": minor
"@spinajs/compiler": minor
---

`spinajs build` records `withOptions: true` on an `http.routes.middlewares` entry that passes options, never their values. A `TenantMiddleware` mounted that way no longer makes every route that declares nothing `tenancy: required` in the manifest: the build cannot see what the options declare, so such a route has no tenancy (`none`), `spinajs doctor` reports it with TEN004 and the tenant-model queries it reaches with TEN010, with or without `--config`, and `spinajs manifest:diff` lists the change once per route. A mount without options, `options: []` included, is unchanged. TEN009 now reports every `TenantMiddleware` entry with options, `{ tenancy: 'required' }` included: with `--config` from the configuration, naming the tenancy, and without it from the manifest's flag, so that the routes of dependencies, which TEN004 and TEN010 leave to their maintainers, are not passed in silence. Options `[{ tenancy: 'required' }]` are quieted by deleting them: `required` is the constructor default. `mountsTenantMiddleware()` answers `true` only for a mount without options; `mountsTenantMiddlewareWithOptions()` is new.
