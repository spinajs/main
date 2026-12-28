# Use different values per environment

Development needs a local SMTP catcher, production needs the real relay, and a developer's machine needs its own credentials. Keep the shared values in one file and add an environment file next to it: the configuration loads the files that match the current environment and merges them over the shared ones.

## When to use

- A value differs between development, staging and production.
- A developer needs local values that never reach version control.
- Code must behave differently in production (hide error details, refuse a test redirect).

## What you need

- Packages: `@spinajs/configuration`
- The environment name, from `--env <name>`, `APP_ENV` or `NODE_ENV`.

## Steps

1. Put the shared values in `config/<module>.js` (or `.json`).
2. Add one file per environment with the environment name before the extension. It needs only the keys that differ.

```
config/
  mailer.js           shared, always loaded
  mailer.dev.js       APP_ENV=dev or development, or nothing set
  mailer.prod.js      APP_ENV=prod or production
  mailer.staging.js   APP_ENV=staging
  mailer.local.js     APP_ENV=local, kept out of git
```

```js title="config/mailer.js"
export default {
  mailer: { fromAddress: 'no-reply@shop.example.com', smtp: { host: 'localhost', port: 1025 } },
};
```

```js title="config/mailer.prod.js"
export default {
  mailer: { smtp: { host: 'smtp-relay.internal', port: 587 } },
};
```

3. Start the app with the environment: `APP_ENV=prod node lib/index.js`, or `node lib/index.js --env prod`. `--env` wins over `APP_ENV`, which wins over `NODE_ENV`.
4. Guard production-only behaviour with the `configuration.isProduction` flag, not with `process.env.NODE_ENV`, so the flag and the loaded files always agree.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';

async function main() {
  const configuration = await DI.resolve(Configuration);

  const env = configuration.get<string>('process.env.APP_ENV');
  const smtpHost = configuration.get<string>('mailer.smtp.host');
  const isProduction = configuration.get<boolean>('configuration.isProduction', false);

  console.log(`environment ${env}, smtp ${smtpHost}`);
  if (!isProduction) {
    console.log('test mail redirects are allowed');
  }
}

void main();
```

## How it works

- The configuration takes the environment from `--env`, else `APP_ENV`, else `NODE_ENV`, else `'development'`, and stores it at `process.env.APP_ENV` in the tree.
- `normalizeEnvironment()` maps `development` to `dev` and `production` to `prod`; any other name stays as it is. The file sources load `*.<name>.js` and `*.<name>.json` with that name.
- Files load in two passes: every shared file, then every environment file. Objects merge deeply, so `mailer.prod.js` changes `mailer.smtp` and keeps `mailer.fromAddress`.
- The same name sets `configuration.isDevelopment`, `isProduction` and `isLocal`. They are ordinary values, set before the files load.

See [Environments](../02-environments.md) and [Config files](../03-config-files.md).

## Variations

- **A staging build that counts as production.** Override the flag in the staging file:

  ```js title="config/configuration.staging.js"
  export default {
    configuration: { isProduction: true },
  };
  ```

- **Pick the environment from code.** Register a `process.env` value before the configuration resolves. Its keys are merged over the process environment in the `process.env` section, and its `APP_ENV` is used when neither `--env` nor `APP_ENV` is set:

  ```ts sample
  import { DI } from '@spinajs/di';
  import { Configuration } from '@spinajs/configuration';

  async function main() {
    DI.register({ APP_ENV: 'local', SMTP_PASSWORD: 'local-only' }).asValue('process.env');

    const configuration = await DI.resolve(Configuration);
    console.log(configuration.get<string>('process.env.SMTP_PASSWORD'));
  }

  void main();
  ```

- **Several apps in one repository.** `--app admin` (or the `app` option) adds `apps/admin/config` to the search list, so each app has its own files over the shared ones; see [Configuration service](../01-configuration-service.md#configuration).
- **One region or customer, not one environment.** An environment applies to the whole process. For values that change per request or per job, use [configuration branches](08-region-values-with-branches.md).

## Pitfalls

- **Long names in file suffixes.** `mailer.production.js` never loads. Use `mailer.prod.js` and `mailer.dev.js`.
- **`APP_ENV` and `NODE_ENV` disagree.** An image that pins `NODE_ENV=production` and sets `APP_ENV=dev` loads the dev files. Check `configuration.isProduction`, not `NODE_ENV`.
- **An empty `APP_ENV`.** `APP_ENV=` means production for the files and the flags.
- **Case.** `Local` and `local` are different environments and load different files.
- **Arrays replace.** An environment file's array replaces the shared file's array; list every entry again.
- **Two formats for one section.** The app's JSON files merge after its JS files, so `mailer.json` wins over `mailer.prod.js`. Use one format per section.
- **A dot in a shared file name.** `mailer.settings.js` is not a shared file: it loads only in an environment named `settings`.

## See also

- [Environments](../02-environments.md)
- [Config files](../03-config-files.md)
- [Give your module a validated config section](01-validated-config-section.md)
- [Keep secrets out of config files](03-keep-secrets-out-of-files.md)
