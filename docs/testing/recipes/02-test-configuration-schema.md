# Test a configuration schema and the code that reads it

A config schema guards what an operator may write, and the class that reads the values must cope with what the schema lets through. The configuration helpers test both: which paths a config breaks, which defaults the schema fills, and how a reader behaves with any value you hand it.

## When to use

- You ship a schema for your module and want a test per rule: required keys, ranges, defaults.
- A class reads settings with `@Config` and you test it without booting a whole app.
- A reader must survive a value that is wrong in production (a schema added later, a file edited by hand).

## What you need

- Packages: `@spinajs/testing` (dev dependency), `@spinajs/configuration`
- The schema object your module registers. See [Schema validation](../../configuration/06-schema-validation.md#schemas-register-for-a-module).

## Steps

1. Check a config against the schema with `configurationViolations({ schemas, config })`. It boots in a child container and returns the paths of the bad values, `[]` when the boot succeeds.
2. Boot a child app with `schemas` and `config` to see the validated values, defaults included.
3. Bind a `@Config` reader built with `new` to that app with `bindConfigurationContainer(instance, app.container)` of `@spinajs/configuration`.
4. For a unit test with no boot, bind it to `fakeContainer({ 'full.path': value })`. Its values are not validated.
5. Put a value the schema refuses into a booted configuration with `setPastSchema(app.config, path, value)`, and check the reader's fallback.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Config, bindConfigurationContainer } from '@spinajs/configuration';
import { configurationViolations, createTestApp, disposeTestApps, fakeContainer, setPastSchema } from '@spinajs/testing';

const MAILER_SCHEMA = {
  $id: 'app/mailer.configuration.schema.json',
  $configurationModule: 'mailer',
  type: 'object',
  properties: {
    host: { type: 'string' },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 587 },
    retryCount: { type: 'integer', minimum: 0, default: 3 },
  },
  required: ['host'],
  additionalProperties: false,
};

class MailerSettings {
  @Config('mailer.port')
  protected Port: number;

  @Config('mailer.retryCount')
  protected RetryCount: number;

  public get port() {
    return this.Port;
  }

  public get attempts() {
    if (!Number.isInteger(this.RetryCount) || this.RetryCount < 0) {
      return 1;
    }
    return this.RetryCount + 1;
  }
}

describe('mailer configuration', () => {
  afterEach(disposeTestApps);

  it('accepts a valid section', async () => {
    const violations = await configurationViolations({ schemas: [MAILER_SCHEMA], config: { mailer: { host: 'smtp.local' } } });
    expect(violations).to.deep.equal([]);
  });

  it('names every bad key', async () => {
    const violations = await configurationViolations({
      schemas: [MAILER_SCHEMA],
      config: { mailer: { port: 70000, retryCount: -1 } },
    });
    expect(violations).to.have.members(['mailer.host', 'mailer.port', 'mailer.retryCount']);
  });

  it('fills the defaults', async () => {
    const app = await createTestApp({ scope: 'child', bootstrap: false, schemas: [MAILER_SCHEMA], config: { mailer: { host: 'smtp.local' } } });
    const settings = bindConfigurationContainer(new MailerSettings(), app.container);
    expect(settings.port).to.equal(587);
    expect(settings.attempts).to.equal(4);
  });

  it('reads values without a boot', () => {
    const settings = bindConfigurationContainer(new MailerSettings(), fakeContainer({ 'mailer.retryCount': 0 }));
    expect(settings.attempts).to.equal(1);
  });

  it('survives a value that got past the schema', async () => {
    const app = await createTestApp({ scope: 'child', bootstrap: false, schemas: [MAILER_SCHEMA], config: { mailer: { host: 'smtp.local' } } });
    setPastSchema(app.config, 'mailer.retryCount', 'three');
    expect(bindConfigurationContainer(new MailerSettings(), app.container).attempts).to.equal(1);
  });
});
```

## How it works

- `configurationViolations` calls `createTestApp({ scope: 'child', bootstrap: false })`. A config the schema refuses makes `Configuration` throw `InvalidConfiguration`, and the helper returns the `path` of each of its `violations`. Any other boot error is rethrown.
- Validation changes the values: defaults are filled and types coerced (`port: '2525'` becomes `2525`). The app you boot shows the config as your code will see it. See [Schema validation](../../configuration/06-schema-validation.md#important-behaviour).
- A `@Config` property reads the configuration of the container that built the instance, or the root container for an instance built with `new`. `bindConfigurationContainer` sets that container on the instance. See [Injecting config values](../../configuration/07-injecting-config-values.md#how-it-works).
- `fakeContainer` answers each read by its full dotted path, so `{ 'mailer.retryCount': 0 }` answers `mailer.retryCount`, not `mailer`.

## Variations

- **Test the schema with the app's other schemas.** Schemas registered in the root container (at import, or by a `Bootstrapper` that ran) apply to the child app too. `schemas` adds yours on top.
- **An environment-specific rule.** `configurationViolations({ schemas, config, env: 'production' })` boots with that `APP_ENV`.
- **Test a full app boot.** `createTestApp({ config, schemas })` in the default root scope runs the bootstrappers too; a refused config rejects with `InvalidConfiguration`.

## Pitfalls

- **A missing module passes.** `config: {}` gives `[]` even with `required: ['host']`: a module nobody configured stays `undefined` and only a warning is logged. Test `{ mailer: {} }` to see the `required` violation.
- **An unknown key is not a violation.** With `additionalProperties: false` it is removed and logged as a warning. Assert on the booted config (`app.config.get('mailer.hots')` is `undefined`) when that matters.
- **`fakeContainer` skips the schema.** Defaults and coercion do not happen there; use a booted child app to test them.

## See also

- [createTestApp](../01-create-test-app.md#configuration-helpers)
- [Schema validation](../../configuration/06-schema-validation.md)
- [Injecting config values](../../configuration/07-injecting-config-values.md)
- [Boot a fresh app for each test](01-fresh-app-per-test.md)
