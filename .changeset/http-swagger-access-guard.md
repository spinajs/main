---
"@spinajs/http-swagger": minor
---

`http.swagger.access` decides who may read `/docs/swagger.json` and `/docs/`: `'public'` (default), `'authenticated'` (401 without a signed-in principal) or `{ policy: '<name>' }`, a `BasePolicy` registered with `@Injectable(BasePolicy)` under that class name. The configuration schema refuses any other value. `SwaggerController` carries `@Policy(SwaggerAccessPolicy)` instead of `@Public`, so the docs routes now list `SwaggerAccessPolicy` in `x-policies`. The static `/docs/ui` and `/docs/static` files stay public.
