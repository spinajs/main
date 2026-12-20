# Give a configuration branch its own value from the database

A row of the `configuration` table belongs to the shared configuration or to one [configuration branch](../../configuration/11-configuration-branches.md), named in its `Scope` column. Insert a second row with the same `Slug` and `Scope` `region:eu`, and every read made inside the `region:eu` branch returns that row's value, while all other reads keep the shared one.

## When to use

- One setting differs per region, market or any other `<kind>:<id>` your app defines: a sender address, a currency, a limit.
- The differing values must change at run time, without editing config files.

## What you need

- Packages: `@spinajs/di`, `@spinajs/configuration`, `@spinajs/configuration-db-source`
- The setup of [Keep settings in the database for operators to change](01-settings-operators-can-change.md). The migration `configuration_db_source_2026_11_26_00_00_00` adds the `Scope` column; `migrate-up` applies it with the other one.
- A `ConfigurationBranchResolver` that names the branch of the current unit of work. The configuration package explains it in [Which branch a read uses](../../configuration/11-configuration-branches.md#which-branch-a-read-uses).

## Steps

1. Register a branch resolver. The one below reads the region from an `AsyncLocalStorage` scope.
2. Insert a row with the same `Slug` as the shared option and `Scope` set to the branch name. The exposed-option sync writes shared rows only, so branch rows are yours to write.
3. Reload the configuration. Set the branch row's `Watch` column too, so the poll applies its later changes: the poll follows each row's own `Watch`, not the option's `watch` flag.
4. Run the work inside the branch. The `@Config` property reads the branch value there and the shared value everywhere else.

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { DI, Injectable } from '@spinajs/di';
import { Config, Configuration, ConfigurationBranchResolver } from '@spinajs/configuration';
import { DbConfig } from '@spinajs/configuration-db-source';

const regionScope = new AsyncLocalStorage<{ region: string }>();

@Injectable(ConfigurationBranchResolver)
export class RegionBranchResolver extends ConfigurationBranchResolver {
  public readonly priority = 50;

  public current(): string | undefined {
    const region = regionScope.getStore()?.region;
    return region === undefined ? undefined : `region:${region}`;
  }
}

export class InvoiceMailer {
  @Config('invoices.fromAddress', {
    defaultValue: 'invoices@example.com',
    expose: true,
    exposeOptions: { type: 'string', group: 'invoices', label: 'Invoice sender', watch: true },
  })
  protected FromAddress: string;

  public sender(): string {
    return this.FromAddress;
  }
}

export async function setRegionSender(region: string, address: string): Promise<void> {
  await DbConfig.insert({
    Slug: 'invoices.fromAddress',
    Scope: `region:${region}`,
    Value: address,
    Type: 'string',
    Group: 'invoices',
    Watch: true,
    Exposed: true,
  });

  const configuration = await DI.resolve(Configuration);
  await configuration.load();
}

export async function senders(mailer: InvoiceMailer): Promise<string[]> {
  await setRegionSender('eu', 'invoices@eu.example.com');

  const shared = mailer.sender();
  const eu = regionScope.run({ region: 'eu' }, () => mailer.sender());
  const us = regionScope.run({ region: 'us' }, () => mailer.sender());

  // ['invoices@example.com', 'invoices@eu.example.com', 'invoices@example.com']
  return [shared, eu, us];
}
```

`region:us` has no row, so its reads fall back to the shared value. To change the EU value later, update the branch row's `Value`: the watch poll applies it, as for a shared row.

## How it works

```mermaid
flowchart LR
  T[configuration table] -->|Scope shared| Shared[shared tree: invoices.fromAddress]
  T -->|Scope region:eu| Branch["$branches / region:eu / invoices.fromAddress"]
  R[RegionBranchResolver] -->|region:eu active| Read["@Config read"]
  Shared --> Read
  Branch --> Read
```

1. `ConfiguratioDbSource` sets a shared row at its `Slug` and a branch row under `$branches.<Scope>.<Slug>`. The configuration checks branch values against the same schemas as shared ones, once per load.
2. A read of a root that a branch sets asks the resolvers for the active branches and lays their values over the shared tree.
3. The watch poll reads every row whose `Watch` column is set, whatever its `Scope`, and writes a branch row with `Configuration.setBranch()`. A branch row without `Watch` changes with a reload.

See [Rows of a branch](../01-database-source.md#rows-of-a-branch).

## Variations

- **Branch values from other sources.** Config files give branch values too, in `branches/<kind>/<id>/` folders or a `$branches` key; see [Giving branch values from a source](../../configuration/11-configuration-branches.md#giving-branch-values-from-a-source). Keep values that never change at run time there, and only the ones operators change in the table.
- **Several branch kinds.** Register one resolver per kind (region, market). Where two active branches set the same path, the resolver with the higher `priority` wins.

## Pitfalls

- **A branch name is lower case `<kind>:<id>`.** A row whose `Scope` is neither `shared` nor a valid branch name (`Region:EU`) is ignored with a warning. So is a row whose `Slug` starts with `$branches`.
- **The HTTP endpoints edit shared rows only.** [`@spinajs/configuration-http`](../../configuration-http/01-configuration-api.md) never lists or changes branch rows, and answers 403 while the request reads a branch. Write branch rows from your own code.
- **Upgrade every replica first.** Write branch rows only once every running instance runs a release that knows the `Scope` column. Before a rollback, run the migration's `down()`: it deletes all branch rows.
- **Values copied once ignore the branch.** A value kept in a field or read in a constructor keeps the branch it was read in. Read the `@Config` property per unit of work.

## See also

- [Rows of a branch](../01-database-source.md#rows-of-a-branch)
- [Configuration branches](../../configuration/11-configuration-branches.md)
- [Apply a changed setting without a restart](02-apply-changes-without-restart.md)
