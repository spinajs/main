# Serve region-specific values with branches

One process serves several regions, and the EU needs a different sender address and VAT note than the US. Put the regional values in a configuration branch, such as `region:eu`, and tell the configuration which branch the current request or job reads. `get()`, `@Config` and every package that reads config then see the regional values inside that unit of work, and the shared values everywhere else.

## When to use

- A value depends on the request or the job, not on the process: a region, a brand, a market.
- Most settings are shared, and only a few differ per group.
- You want the existing services, including framework packages, to pick up the difference without a change.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/di`
- A way to know the current group in your code: here an `AsyncLocalStorage` that your request or job entry point fills.

## Steps

1. Put the shared values in the usual file, and the regional ones in a branch folder `branches/<kind>/<id>/` of your config dir. A branch file has the shape of the shared one and holds only what differs:

```json title="config/mail.json"
{ "mail": { "from": "noreply@shop.example.com", "vatNote": "" } }
```

```json title="config/branches/region/eu/mail.json"
{ "mail": { "from": "noreply@eu.shop.example.com", "vatNote": "Prices include EU VAT." } }
```

2. Write a `ConfigurationBranchResolver`. `current()` returns the branch name of the current unit of work, or `undefined` outside one.
3. Register it with `@Injectable(ConfigurationBranchResolver)` before the configuration resolves.
4. Run each request or job inside the scope. Code inside it reads the branch.

```ts sample
import { AsyncLocalStorage } from 'async_hooks';
import { DI, Injectable } from '@spinajs/di';
import { Config, Configuration, ConfigurationBranchResolver } from '@spinajs/configuration';

const regionScope = new AsyncLocalStorage<string>();

@Injectable(ConfigurationBranchResolver)
export class RegionBranchResolver extends ConfigurationBranchResolver {
  public readonly priority = 50;

  // Called on every read of a root a branch sets: keep it cheap.
  public current() {
    const region = regionScope.getStore();
    return region === undefined ? undefined : `region:${region.toLowerCase()}`;
  }
}

@Injectable()
export class InvoiceMailer {
  @Config('mail.from')
  protected From: string;

  @Config('mail.vatNote', { defaultValue: '' })
  protected VatNote: string;

  public header() {
    return `From: ${this.From} ${this.VatNote}`.trim();
  }
}

async function main() {
  await DI.resolve(Configuration);
  const mailer = DI.resolve(InvoiceMailer);

  console.log(mailer.header()); // From: noreply@shop.example.com
  await regionScope.run('eu', async () => {
    console.log(mailer.header()); // From: noreply@eu.shop.example.com Prices include EU VAT.
  });
}

void main();
```

The same singleton answers differently inside and outside the scope, because `@Config` reads on every access.

## How it works

```mermaid
sequenceDiagram
  participant S as InvoiceMailer
  participant C as Configuration
  participant R as RegionBranchResolver
  S->>C: get('mail.from')
  C->>C: does a branch set the root mail
  C->>R: current()
  R-->>C: 'region:eu'
  C-->>S: the region:eu value laid over the shared mail section
```

- Every source can give branch values: the file sources read `branches/<kind>/<id>/` folders and a `$branches` key in any file, and a custom source returns `{ $branches: { 'region:eu': { ... } } }` from `Load()`.
- The configuration takes `$branches` out of the shared tree and checks each branch against the same module schemas, once per load. A branch the schemas refuse is refused alone: the boot goes on, and reads inside that branch of the roots it sets throw.
- A read of a root no branch sets never calls a resolver. Otherwise the active branches are laid over the shared values, value by value, the weakest first.
- With several resolvers, `activeBranches()` lists their branches by `priority`, and the higher priority wins where two set the same path.

See [Configuration branches](../11-configuration-branches.md) and [Branch folders](../03-config-files.md#branch-folders).

## Variations

- **Branch values in one file.** Instead of folders, a `$branches` key in any config file:

  ```json
  { "$branches": { "region:eu": { "mail": { "from": "noreply@eu.shop.example.com" } } } }
  ```

- **Values created at run time.** A `ConfigurationBranchProvider` answers branch values no source had at load (a brand an operator adds while the app runs). It loads and caches them itself; the configuration checks each map it answers. See [Providers](../11-configuration-branches.md#values-known-only-at-run-time-providers).
- **Change one branch value without a reload.** `configuration.setBranch('region:eu', 'mail.from', 'billing@eu.shop.example.com')` checks the value and sets it in that branch only.
- **Tenants.** `@spinajs/tenancy` registers its own resolver for tenant branches; see [configuration overrides per tenant](../../tenancy/08-configuration-overrides.md).

## Pitfalls

- **Values read once.** `@AutoinjectNamedService`, `@AutoinjectService`, reads in a constructor or in `resolve()`, and values kept in fields hold the branch of the unit of work they ran in. Read through `@Config` or `get()` at the moment of use, or ask `configuration.isBranched(path)` and refuse a branched path.
- **Branch names.** A name is `<kind>:<id>` in lower case, matching `^[a-z][a-z0-9_-]{0,31}:[a-z0-9_-]{1,64}$`. Any other name in a source fails the load with `InvalidConfiguration`. Any other name from `current()` is ignored, and the read gets the shared values: normalize the id, and refuse a request whose region you do not know.
- **Arrays replace whole.** An array in a branch replaces the shared array; list every entry.
- **Keys with a dot.** `{ "mail.from": "x" }` at the root of a branch refuses the branch. Write `{ "mail": { "from": "x" } }`.
- **`set()` and `merge()`.** They change the shared tree only, never a branch.
- **The browser.** `BrowserFrameworkConfiguration` keeps no branches.

## See also

- [Configuration branches](../11-configuration-branches.md)
- [Config files: branch folders](../03-config-files.md#branch-folders)
- [Custom configuration sources: branch values](../04-custom-configuration-sources.md#branch-values)
- [Use different values per environment](02-values-per-environment.md)
