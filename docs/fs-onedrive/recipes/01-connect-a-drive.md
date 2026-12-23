# Connect a OneDrive or SharePoint drive and check it at boot

Point a named `fs` provider at one drive: a SharePoint document library shared by the whole app, or one user's OneDrive. The provider signs in with an Entra ID app registration, and a short boot check makes a wrong secret, a missing permission or a wrong drive stop the app at start instead of on the first upload.

## When to use

- Your app stores or reads documents in a SharePoint library or a user's OneDrive.
- Several drives are in play (a shared library and per-user drives) and code should pick them by provider name.
- You want a configuration mistake to fail the deployment, not a user request hours later.

## What you need

- Packages: `@spinajs/fs-onedrive`, `@spinajs/fs`, `@spinajs/di`
- An Entra ID app registration with a client secret. Give it Microsoft Graph **application** permissions with admin consent: `Files.ReadWrite.All` reaches every user's OneDrive and every library; `Sites.ReadWrite.All` is needed next to it for upload sessions (files above `simpleUploadLimit`, `exclusive` uploads and `append()`); `Sites.Selected` reaches only the sites an admin grants to the app. `fsOneDrive` always requests the `https://graph.microsoft.com/.default` scope, so these permissions alone decide what it can reach.
- The drive id of the library (Graph `GET /sites/{site-id}/drive` returns it), or the id or user principal name of the user whose OneDrive you use.
- A temp provider named `fs-temp`: `writeStream()`, `append()`, `download()`, `metadata()`, `zip()` and `unzip()` stage files there.

## Steps

1. Keep the three credentials outside the config file. Read them from the environment, one variable each:

```sh
ONEDRIVE_TENANT_ID=<tenant-id>
ONEDRIVE_CLIENT_ID=<application-client-id>
ONEDRIVE_CLIENT_SECRET=<client-secret-value>
SHAREPOINT_DRIVE_ID=<drive-id>
```

2. Subclass `fsOneDrive`. The base class builds the credential and the Graph client but requests no token at boot, so a wrong secret shows up only on the first Graph call. The subclass makes that call in `resolve()`: it fetches the drive itself. It also adds a `user` key, declared with `@OptionsSchema()`, so one class serves a library (`drive`) and a user's OneDrive (`user`).

```ts sample
import { InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsOneDrive, IOnedriveConfig } from '@spinajs/fs-onedrive';

export interface IDriveConfig extends IOnedriveConfig {
  /** Object id or user principal name; when set, the provider uses that user's OneDrive instead of `drive`. */
  user?: string;
}

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({ type: 'object', properties: { user: { type: 'string' } } })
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
    this.Logger.info({ provider: this.Name, type: drive.driveType, drive: drive.id }, 'OneDrive provider ${provider} connected to ${type} drive ${drive}');
  }

  protected driveRoot(): string {
    return this.Options.user ? `/users/${encodeURIComponent(this.Options.user)}/drive` : super.driveRoot();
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

4. Import the subclass module before `fsService` resolves, then ask for a drive by name. The file operations are inherited from `fsOneDrive`. For files too large for memory see recipe [02](02-large-files.md).

```ts sample
import { DI } from '@spinajs/di';
import { fsService, getFs } from '@spinajs/fs';

export async function listContracts(): Promise<string[]> {
  // Rejects when a drive entry has a wrong secret, a missing permission or an unknown drive.
  await DI.resolve(fsService);
  return getFs('contracts').list('/');
}
```

## How it works

1. `fsService.resolve()` reads `fs.providers` and finds the class whose name equals `service` (`'fsGraphDrive'`) among the types registered under `fs`.
2. The entry is checked against the options schemas of `fsOneDrive` and `fsGraphDrive`: an empty `tenantId`, `clientId` or `clientSecret` throws `InvalidConfiguration` here. `DI.resolve(fsGraphDrive, [options])` then creates one instance per `name` (`@PerInstanceCheck()`) and stores the checked copy in `Options`.
3. `fsOneDrive.resolve()` creates a `ClientSecretCredential` from `tenantId`, `clientId` and `clientSecret` and a Graph `Client` whose auth provider asks the credential for a token on every request.
4. The subclass then calls `GET /drives/{drive}` or `GET /users/{user}/drive`. That first request fetches the token, so a wrong tenant, client id or secret fails here, and so do a missing permission and an unknown drive or user.
5. `fsService.resolve()` awaits each provider in turn, so the error stops the boot.

The configuration keys, the boot flow and the members a subclass can use are in [OneDrive provider](../01-onedrive-provider.md).

## Variations

- **Do not block the boot on Graph.** Catch the error in `resolve()` and log it with `this.Logger.error(...)`. The app starts while Graph is down, and the first file call fails instead.
- **A national cloud.** The config section `fs.onedrive` (`aad_endpoint`, `graph_endpoint`) moves the sign-in host and the Graph host of every OneDrive provider in the app, but the token scope stays `https://graph.microsoft.com/.default` until your subclass redeclares `GRAPH_SCOPE`: see [Change the Graph cloud or token](../02-extending-the-provider.md#change-the-graph-cloud-or-token), which also shows how providers of one app use different clouds.
- **Secrets from a vault.** Instead of environment variables, resolve `clientSecret` through a configuration protocol: see [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md).
- **Log Graph traffic.** `debug: true` on an entry makes the Graph client print the URL of every request of that provider to `console`, not to the logger. The URLs hold file names.

## Pitfalls

- **Delegated permissions do not work.** The provider signs in as the app, with no user. Permissions of type "Delegated" and paths under `/me` fail; use application permissions and `/users/{user}/drive`.
- **Building item paths from `drive` by hand.** `driveRoot()` and `itemPath()` are inherited. Override `driveRoot()`, as `fsGraphDrive` does, to use `/users/{user}/drive`; `itemPath()` follows it.
- **Forgetting the decorators on the subclass.** Without `@Injectable('fs')` boot fails with `ResolveException: Type fsGraphDrive not registered`. Without `@PerInstanceCheck()` the two entries above share one instance and one set of options.
- **Secrets in committed files.** Never write a tenant id, client id or secret into a config file in the repository; the entries above only read the environment.
- **`fs-temp` is looked up on first use.** Without an `fs-temp` provider, `download()` and the other operations that stage files fail with `ResolveException` at that call, not at boot.

## See also

- [OneDrive provider](../01-onedrive-provider.md)
- [Extending the provider](../02-extending-the-provider.md)
- [Upload large files and stream them back](02-large-files.md)
- [Store files by purpose with named providers](../../fs/recipes/01-named-providers.md)
