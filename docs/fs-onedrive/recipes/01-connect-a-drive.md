# Connect a OneDrive or SharePoint drive and check it at boot

Point a named `fs` provider at one drive: a SharePoint document library shared by the whole app, or one user's OneDrive. The provider signs in with an Entra ID app registration, and a short boot check makes a wrong secret, a missing permission or a wrong drive stop the app at start instead of on the first upload.

## When to use

- Your app stores or reads documents in a SharePoint library or a user's OneDrive.
- Several drives are in play (a shared library and per-user drives) and code should pick them by provider name.
- You want a configuration mistake to fail the deployment, not a user request hours later.

## What you need

- Packages: `@spinajs/fs-onedrive`, `@spinajs/fs`, `@spinajs/di`
- An Entra ID app registration with a client secret. Give it Microsoft Graph **application** permissions with admin consent: `Files.ReadWrite.All` reaches every user's OneDrive and every library; `Sites.Selected` reaches only the sites an admin grants to the app. `fsOneDrive` always requests the `https://graph.microsoft.com/.default` scope, so these permissions alone decide what it can reach.
- The drive id of the library (Graph `GET /sites/{site-id}/drive` returns it), or the id or user principal name of the user whose OneDrive you use.
- A temp provider named `fs-temp` if your subclass stages files in `TempFs` (recipe [02](02-large-files-without-writestream.md) does).

## Steps

1. Keep the three credentials outside the config file. Read them from the environment, one variable each:

```sh
ONEDRIVE_TENANT_ID=<tenant-id>
ONEDRIVE_CLIENT_ID=<application-client-id>
ONEDRIVE_CLIENT_SECRET=<client-secret-value>
SHAREPOINT_DRIVE_ID=<drive-id>
```

2. Subclass `fsOneDrive`. The base class builds the credential and the Graph client but requests no token at boot, so a wrong secret shows up only on the first Graph call. The subclass makes that call in `resolve()`: it fetches the drive itself. It also adds a `user` key, so one class serves a library (`drive`) and a user's OneDrive (`user`).

```ts sample
import { InvalidConfiguration } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsOneDrive, IOnedriveConfig } from '@spinajs/fs-onedrive';

export interface IDriveConfig extends IOnedriveConfig {
  /** Object id or user principal name; when set, the provider uses that user's OneDrive instead of `drive`. */
  user?: string;
}

@Injectable('fs')
@PerInstanceCheck()
export class fsGraphDrive extends fsOneDrive {
  constructor(public Options: IDriveConfig) {
    super(Options);
  }

  public async resolve() {
    await super.resolve();

    if (!this.Options.drive && !this.Options.user) {
      throw new InvalidConfiguration(`OneDrive provider ${this.Name} needs a drive or a user`);
    }

    const drive: { id: string; driveType: string } = await this.Client.api(this.driveRoot()).select('id,driveType').get();
    this.Logger.info(`OneDrive provider ${this.Name} connected to ${drive.driveType} drive ${drive.id}`);
  }

  protected driveRoot(): string {
    return this.Options.user ? `/users/${encodeURIComponent(this.Options.user)}/drive` : `/drives/${this.Options.drive}`;
  }
}
```

3. Add one provider entry per drive, with `service` set to the subclass name. Both entries use the same app registration; each `name` gets its own instance and its own Graph client.

```ts sample
const config = {
  fs: {
    defaultProvider: 'fs-local',
    providers: [
      { service: 'fsNative', name: 'fs-local', basePath: './data' },
      { service: 'fsNative', name: 'fs-temp-local', basePath: './data/temp' },
      { service: 'fsTemp', name: 'fs-temp', provider: 'fs-temp-local', cleanup: true },
      {
        service: 'fsGraphDrive',
        name: 'contracts',
        tenantId: process.env.ONEDRIVE_TENANT_ID,
        clientId: process.env.ONEDRIVE_CLIENT_ID,
        clientSecret: process.env.ONEDRIVE_CLIENT_SECRET,
        drive: process.env.SHAREPOINT_DRIVE_ID,
        debug: false,
      },
      {
        service: 'fsGraphDrive',
        name: 'finance-onedrive',
        tenantId: process.env.ONEDRIVE_TENANT_ID,
        clientId: process.env.ONEDRIVE_CLIENT_ID,
        clientSecret: process.env.ONEDRIVE_CLIENT_SECRET,
        user: '<user-object-id-or-upn>',
        debug: false,
      },
    ],
  },
};

export default config;
```

4. Import the subclass module before `fsService` resolves, then ask for a drive by name. `fsGraphDrive` implements no file operation yet, so every call still rejects with `MethodNotImplemented`; add the operations you call as shown in [Extending the provider](../02-extending-the-provider.md#onedrive-provider-implement-file-operations) and in recipe [02](02-large-files-without-writestream.md).

```ts sample
import { DI } from '@spinajs/di';
import { fs, fsService, getFs } from '@spinajs/fs';

export async function openContracts(): Promise<fs> {
  // Rejects when a drive entry has a wrong secret, a missing permission or an unknown drive.
  await DI.resolve(fsService);
  return getFs('contracts');
}
```

## How it works

1. `fsService.resolve()` reads `fs.providers` and finds the class whose name equals `service` (`'fsGraphDrive'`) among the types registered under `fs`.
2. `DI.resolve(fsGraphDrive, [entry])` creates one instance per `name` (`@PerInstanceCheck()`) and stores the entry in `Options`.
3. `fsOneDrive.resolve()` creates a `ClientSecretCredential` from `tenantId`, `clientId` and `clientSecret` (an empty one throws here) and a Graph `Client` whose auth provider asks the credential for a token on every request.
4. The subclass then calls `GET /drives/{drive}` or `GET /users/{user}/drive`. That first request fetches the token, so a wrong tenant, client id or secret fails here, and so do a missing permission and an unknown drive or user.
5. `fsService.resolve()` awaits each provider in turn, so the error stops the boot.

The configuration keys, the boot flow and the members a subclass can use are in [OneDrive provider](../01-onedrive-provider.md).

## Variations

- **Do not block the boot on Graph.** Catch the error in `resolve()` and log it with `this.Logger.error(...)`. The app starts while Graph is down, and the first file call fails instead.
- **A national cloud.** The config section `fs.onedrive` (`aad_endpoint`, `graph_endpoint`) moves the sign-in host and the Graph host of every OneDrive provider in the app, but the token scope stays `https://graph.microsoft.com/.default`. `GRAPH_SCOPE` is typed as that literal, so a TypeScript subclass cannot redeclare it. Override `resolve()` and replace `this.Client` with one that asks for the cloud's scope: see [Change the Graph cloud or token](../02-extending-the-provider.md#change-the-graph-cloud-or-token). That also lets providers of one app use different clouds.
- **Secrets from a vault.** Instead of environment variables, resolve `clientSecret` through a configuration protocol: see [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md).
- **Log Graph traffic.** `debug: true` on an entry turns on `debugLogging` of the Graph client for that provider.

## Pitfalls

- **Delegated permissions do not work.** The provider signs in as the app, with no user. Permissions of type "Delegated" and paths under `/me` fail; use application permissions and `/users/{user}/drive`.
- **`drive` alone does nothing in `fsOneDrive`.** The base class stores it but never reads it. Your subclass builds paths from it, as `driveRoot()` does.
- **Forgetting the decorators on the subclass.** Without `@Injectable('fs')` boot fails with `ResolveException: Type fsGraphDrive not registered`. Without `@PerInstanceCheck()` the two entries above share one instance and one set of options.
- **Secrets in committed files.** Never write a tenant id, client id or secret into a config file in the repository; the entries above only read the environment.
- **`fs-temp` is looked up on first use.** A subclass that stages files in `TempFs` without an `fs-temp` provider fails with `ResolveException` at that call, not at boot.

## See also

- [OneDrive provider](../01-onedrive-provider.md)
- [Extending the provider](../02-extending-the-provider.md)
- [Implement large-file uploads and streamed reads in a OneDrive subclass](02-large-files-without-writestream.md)
- [Store files by purpose with named providers](../../fs/recipes/01-named-providers.md)
