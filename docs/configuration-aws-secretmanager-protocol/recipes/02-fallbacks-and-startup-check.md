# Run locally without AWS and fail fast in production

A developer laptop has no access to the production secrets, and a production server must not start with a missing password. Give development values a fallback with `?default=` or `?optional=true`, and check at startup that production resolved every AWS value.

## When to use

- The app should start on a laptop or in CI without AWS credentials.
- Some values are nice to have (a banner text, a feature flag) and may be missing.
- A production deployment with a wrong IAM policy should stop at startup, not fail on the first query.

## What you need

- Packages: `@spinajs/configuration-aws-secretmanager-protocol`, `@spinajs/configuration`, `@spinajs/di`
- The AWS references from [Load secrets and settings from AWS into your config](01-load-secrets-and-settings.md).
- Environment-specific config files: `config/<name>.dev.js` loads on top of `config/<name>.js` when `APP_ENV` is `dev` or `development`. See [Environments](../../configuration/02-environments.md).

## Steps

1. Keep production references without a fallback for values the app cannot run without. Add `?optional=true` or `?default=` only to values that may be missing.

   ```js
   // config/orders.js
   export default {
     orders: {
       db: {
         user: 'aws-secrets://prod/orders/db#username',
         password: 'aws-secrets://prod/orders/db#password',
       },
       features: {
         // '' when the parameter is missing or unreadable
         bannerText: 'aws-parameters:///prod/orders/features/banner?optional=true',
         // always a string: compare with 'true', do not test truthiness
         newCheckout: 'aws-parameters:///prod/orders/features/newCheckout?default=false',
       },
     },
   };
   ```

2. Override the credentials for development in `config/orders.dev.js`. A developer with access to the dev account gets the real dev secret, everyone else gets the default.

   ```js
   // config/orders.dev.js
   export default {
     orders: {
       db: {
         user: 'aws-secrets://dev/orders/db?default=postgres#username',
         password: 'aws-secrets://dev/orders/db?default=postgres#password',
       },
     },
   };
   ```

3. After the configuration resolves, look for strings that still start with `aws-secrets://` or `aws-parameters://`. A fetch that failed without a fallback leaves exactly such a string. Stop startup in production; only warn elsewhere.

```ts sample
import '@spinajs/configuration-aws-secretmanager-protocol';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

const UNRESOLVED = /^aws-(secrets|parameters):\/\//;

function findUnresolved(node: unknown, path: string[] = []): string[] {
  if (typeof node === 'string') {
    return UNRESOLVED.test(node) ? [path.join('.')] : [];
  }
  if (node && typeof node === 'object') {
    return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => findUnresolved(value, [...path, key]));
  }
  return [];
}

export async function loadConfiguration(): Promise<Configuration> {
  const config = await DI.resolve(Configuration);
  const unresolved = findUnresolved(config.RootConfig);

  if (unresolved.length > 0) {
    const message = `AWS configuration values not resolved: ${unresolved.join(', ')}`;
    if (config.get<boolean>('configuration.isProduction')) {
      throw new Error(message);
    }
    console.warn(message);
  }

  return config;
}

async function main() {
  const config = await loadConfiguration();
  const newCheckout = config.get<string>('orders.features.newCheckout') === 'true';
  console.log(newCheckout);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

## How it works

1. Each protocol wraps its AWS call in `try`/`catch`. On an error, `resolveFallback()` returns the `default` value when the string has one, else `''` for `optional=true`.
2. With neither, the error is rethrown. `FrameworkConfiguration.loadProtocolVars()` logs `Error loading configuration var for key ...` and keeps the original string; the load goes on.
3. That kept string is what `findUnresolved()` finds. `configuration.isProduction` is `true` when `APP_ENV` (or `NODE_ENV`) is `prod` or `production`.

See [Fallbacks and failures](../03-fallbacks-and-failures.md#how-it-works) for the full rules.

## Variations

- **Check one section only.** Walking `config.RootConfig` reads every key, which also computes the lazy `ConfigVar` values of other protocols. Pass `config.get('orders')` to check only your own section.
- **Same file for all environments.** Skip the `.dev.js` override and put `?default=` on the production reference. Startup then never fails on that value, so use it only for values with a safe default.
- **Fallback with special characters.** The default is decoded like a URL query: write `%23` for `#`, `%26` for `&` and `%2B` for `+`.

## Pitfalls

- **A fallback hides every error.** `?default=` applies to a missing secret, missing credentials, `AccessDenied` and throttling alike. The only trace is a warning in `InternalLogger`, so do not put fallbacks on production credentials.
- **`?optional=1`.** Only `optional=true` is a fallback. A misspelt parameter, such as `?Default=`, is logged as unknown and ignored.
- **Empty is not missing.** A secret that exists but has no value, or a `#key` that is not in the JSON, resolves to `''` and the default is not used.
- **Fallbacks are strings.** `?default=false` gives `'false'`, which is truthy. On a `/*` hierarchy the fallback is a string too, not `{}`.
- **Two `?`.** `?versionStage=AWSCURRENT?default=x` makes the stage `AWSCURRENT?default=x`. Join parameters with `&`.

## See also

- [Fallbacks and failures](../03-fallbacks-and-failures.md)
- [Environments](../../configuration/02-environments.md)
- [Config files](../../configuration/03-config-files.md)
- [Load secrets and settings from AWS into your config](01-load-secrets-and-settings.md)
