# Configuration

A config file of your app, a value per environment, and a service that reads it through `@Config`. Packages: `@spinajs/configuration`, `@spinajs/di`.

## The code

```ts sample title="src/config/mailer.ts"
export default {
  mailer: {
    fromAddress: 'billing@example.com',
    replyTo: process.env.MAILER_REPLY_TO ?? 'support@example.com',
  },
};
```

```ts sample title="src/config/mailer.dev.ts"
export default {
  mailer: { fromAddress: 'dev@localhost' },
};
```

The service reads the merged value:

```ts sample title="src/services/mailer.ts"
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';

@Injectable()
export class Mailer {
  @Config('mailer.fromAddress', { defaultValue: 'no-reply@localhost' })
  protected FromAddress: string;

  @Config('mailer.replyTo')
  protected ReplyTo: string;

  public envelope(to: string) {
    return { from: this.FromAddress, replyTo: this.ReplyTo, to };
  }
}
```

```ts sample title="src/index.ts"
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Mailer } from './services/mailer.js';

await DI.resolve(Configuration);
const mailer = await DI.resolve(Mailer);
console.log(mailer.envelope('ada@example.com'));
```

`APP_ENV=production node lib/index.js` prints `billing@example.com` as the sender. Without `APP_ENV` and `NODE_ENV` the environment is `development`, so `mailer.dev.js` loads and the sender is `dev@localhost`.

## What happens

1. `DI.resolve(Configuration)` loads the config files. The app's `lib/config` folder (the compiled `src/config`) is searched after the config folders of the installed `@spinajs/*` packages, so its values win.
2. Each folder loads in two passes: the common files (`mailer.js`), then the files of the environment (`mailer.dev.js` when `APP_ENV` is `dev`). A scalar from the environment file replaces the common one.
3. A config file is a module: `process.env.MAILER_REPLY_TO` is read when the file loads, so the environment can override a value without a new file.
4. `@Config('mailer.fromAddress', …)` turns `FromAddress` into a getter. Every read calls `configuration.get('mailer.fromAddress', 'no-reply@localhost')`, so the default applies only when no file sets the key.
5. Reading a `@Config` property before the `Configuration` is resolved throws `InvalidOperation`; resolve it first, as the entry does.

## Next

- [`@spinajs/configuration`](../configuration/README.md): search folders, sources, config var protocols and schema validation.
- [Environments](../configuration/02-environments.md): how `APP_ENV` picks the files.
- [REST controller](03-rest-controller.md): a controller reads its config the same way.
