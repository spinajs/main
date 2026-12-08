# Give each tenant its own configuration values

Acme sends mail from its own address, Globex has exports turned off. Inside a tenant's scope the configuration reads the tenant's values at the paths you allow, so `@Config` properties and `get()` calls answer per tenant with no change to the services that read them.

## When to use

- A few configuration values differ per tenant: a sender address, a feature switch, a limit.
- Tenants change those values at run time (an admin page writes them to the tenant's settings).
- Services already read the value with `@Config` or `Configuration.get`, and should not learn about tenants.

## What you need

- Packages: `@spinajs/tenancy`, `@spinajs/configuration`
- Config key: `tenancy.config.overridable`, the dotted paths a tenant may override.
- A tenant's values in `TenantRecord.settings`, from the registry (here `tenancy.tenants[].settings`).

## Steps

1. List the paths a tenant may override in `tenancy.config.overridable`. Use leaf paths, never a secret or a security switch.
2. Put the tenant's values in its settings, in the configuration's shape (`{ mail: { from } }`) or under the dotted key (`'mail.from'`, which wins).
3. Read the value as usual: a `@Config` property, or `Configuration.get` inside the scope.
4. Enter the tenant through an entry point that admits it (`admitTenant`, `forEachTenant`, the HTTP middleware, the queue and scheduler hooks). Code that enters with `runInTenant` alone calls `loadTenantSettings(id)` first.

```ts sample
import { DI } from '@spinajs/di';
import { Config, Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { admitTenant, runInTenant } from '@spinajs/tenancy';

export class MailConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      mail: { from: 'noreply@app.example', enabled: true },
      tenancy: {
        config: { overridable: ['mail.from', 'mail.enabled'] },
        tenants: [
          { id: 'acme', settings: { mail: { from: 'hello@acme.example' } } },
          { id: 'globex', settings: { 'mail.enabled': false, plan: 'pro' } },
          { id: 'initech' },
        ],
      },
    };
  }
}

DI.register(MailConfiguration).as(Configuration);

// Knows nothing about tenants.
export class Mailer {
  @Config('mail.from')
  protected From: string;

  @Config('mail.enabled', { defaultValue: true })
  protected Enabled: boolean;

  public async send(to: string, subject: string): Promise<void> {
    if (!this.Enabled) {
      console.log(`mail is off, "${subject}" not sent`);
      return;
    }
    console.log(`from ${this.From} to ${to}: ${subject}`);
  }
}

export async function sendWelcome(tenantId: string, to: string): Promise<void> {
  // Admission also loads the tenant's settings into this process.
  const tenant = await admitTenant(tenantId);
  await runInTenant(tenant.id, async () => {
    const mailer = await DI.resolve(Mailer);
    await mailer.send(to, 'Welcome');
  });
}

export async function demo(): Promise<void> {
  await sendWelcome('acme', 'ann@acme.example'); // from hello@acme.example
  await sendWelcome('globex', 'gus@globex.example'); // mail is off
  await sendWelcome('initech', 'ivy@initech.example'); // from noreply@app.example
}
```

`plan` in globex's settings is not a listed path, so it never reaches the configuration: settings are free-form, and only listed paths are laid over it.

## How it works

- `@spinajs/tenancy` registers a configuration branch resolver: inside tenant `acme` the configuration reads the branch `tenant:acme` over the shared values. Outside a tenant, and across all tenants, every read answers the shared value.
- Its branch provider answers that branch from the tenant's settings at the listed paths. A listed path opens the paths below it; it does not open its parent (`mail.from` listed: a tenant's `mail.retries` is never read).
- The settings are loaded when a tenant is admitted, and kept per process. Values older than `tenancy.registryCacheMs` are answered and read again in the background.
- The configuration checks the values against the module schemas: a stored `'false'` at a boolean path reads `false`; a refused value is dropped with a warning and the tenant keeps its other values.
- A `@Config` property calls `get` on every read, so a shared service follows the unit of work it runs in.

Full detail: [Configuration overrides per tenant](../08-configuration-overrides.md) and [Configuration branches](../../configuration/11-configuration-branches.md).

## Variations

- **Values known in advance.** Give them in a config file under `$branches`, with the branch name `tenant:<id>`. Source values are trusted like the rest of the file (the allow list does not filter them); a tenant's run-time settings win over them.

  ```json
  {
    "$branches": {
      "tenant:acme": { "mail": { "from": "hello@acme.example" } }
    }
  }
  ```

- **Write a tenant's settings at run time.** Check them first, write them, then drop the cached record and load them again:

  ```ts sample
  import { checkTenantSettings, loadTenantSettings, tenantRegistry } from '@spinajs/tenancy';

  export async function updateTenantSettings(
    tenantId: string,
    settings: Record<string, unknown>,
    save: (id: string, settings: Record<string, unknown>) => Promise<void>,
  ): Promise<void> {
    // InvalidConfiguration names the key the schemas refuse.
    await checkTenantSettings(settings);
    await save(tenantId, settings);
    (await tenantRegistry()).invalidate(tenantId);
    await loadTenantSettings(tenantId);
  }
  ```

  With the tenant table of `@spinajs/tenancy-orm`, `TenantSettingsService` does all of this and writes only listed paths; see [Writing a tenant's settings](../../tenancy-orm/01-tenant-table.md#writing-a-tenants-settings).

## Pitfalls

- **Entering with `runInTenant` alone.** A read of a listed root for a tenant whose settings this process has not loaded throws `TenantSettingsUnavailable`. Admit the tenant or `await loadTenantSettings(id)` first.
- **Values copied once.** A value read in a constructor, in `resolve()`, through `@AutoinjectService` or kept in a field stays the value of the first unit of work. Read it through `@Config` or `get` where it is used.
- **Listing a closed root.** Paths under `tenancy`, `db`, `authz`, `authn`, `audit`, `fs`, `system`, `process`, `configuration`, `configuration_db_source`, `https`, `logger`, `telemetry`, `otel` or `cache` fail the boot with `InvalidOption`. Per-tenant storage is configured with [tenant file providers](07-store-each-tenants-files-apart.md), not overrides.
- **The configuration API inside a tenant.** `@spinajs/configuration-http` answers 403 inside a tenant scope: it serves only the shared values.

## See also

- [Configuration overrides per tenant](../08-configuration-overrides.md)
- [Configuration](../06-configuration.md)
- [Configuration branches](../../configuration/11-configuration-branches.md)
- [Load tenants from your own database or service](02-load-tenants-from-your-store.md)
