# Extending the provider

`fsOneDrive` handles configuration, credentials, the Graph client and the file operations. Subclass it to address another drive root, to change how an operation works, or to point the client at another Graph cloud, and select the subclass with the `service` key of the provider entry.

Use this when the inherited behaviour does not fit. Every `doX` hook is implemented; override the ones you want to change.

## How it works

1. You declare `class MyDrive extends fsOneDrive` and decorate it with `@Injectable('fs')` and `@PerInstanceCheck()`. `@Injectable('fs')` adds the class to the `fs` list when its module is imported; without it the subclass is not registered.
2. You set `service: 'MyDrive'` on the provider entry in `fs.providers`. `fsService` matches it against the class `name` of every type registered under `fs`.
3. The entry is checked against the options schema of `fsOneDrive` and, when it has one, of `MyDrive`. `fsService` resolves `MyDrive` with the checked copy as constructor argument. The inherited constructor stores it in `Options`.
4. `MyDrive.resolve()` runs. When you do not override it, `fsOneDrive.resolve()` builds `OneDriveCredentials` and `Client`; `TempFs` is looked up lazily on first use. When you override it, call `super.resolve()` first.
5. Your overridden `doX` hooks use `this.Client` (an authenticated Graph client) and `this.Options` (the entry, including your own keys).
6. `fsService` publishes the instance under `name`. Callers reach it through `getFs()` or `@FileSystem()` without knowing the subclass; the registered [middlewares](../fs/07-middlewares.md) run around its public methods.

`fsOneDrive` stays registered next to your subclass. Entries with `service: 'fsOneDrive'` keep getting the base class.

## Configuration

The subclass reads the same keys as `fsOneDrive` ([OneDrive provider: Configuration](01-onedrive-provider.md#configuration)). Only `service` changes.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `fs.providers[].service` | `string` | none | class name of your subclass | Selects the subclass for this entry |
| `fs.providers[].drive` | `string` | none | Graph drive id; optional when the subclass overrides `driveRoot()` | `driveRoot()` and `itemPath()` build `/drives/{drive}/...` paths from it |
| `fs.providers[].<your key>` | any | none | any | Extra keys land in `Options`; extend `IOnedriveConfig` to type them and declare them with `@OptionsSchema()`, or each one is logged as unknown |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `fsOneDrive` subclass | `fs` key, registered by `@Injectable('fs')` at import; `@PerInstanceCheck()` keyed on `name` | `fsOneDrive` | Any `fs` provider | Override the protected `doX` hooks you need; select with `service: '<ClassName>'` |
| Graph connection in `resolve()` | Protected fields `Client`, `OneDriveCredentials`, `TempFs` | `ClientSecretCredential` + `Client.initWithMiddleware()` against `fs.onedrive.graph_endpoint` | none shipped | Override `resolve()`, call `super.resolve()`, reassign `this.Client` |

What a subclass can override:

| Member | Override to |
| --- | --- |
| `doRead`, `doReadStream`, `doDownload`, `doExists`, `doDirExists`, `doIsDir`, `doHasEntries`, `doStat`, `doList`, `doHash`, `doMetadata` | Change how files are read and looked up |
| `doWrite`, `doWriteStream`, `doAppend`, `doUpload`, `doMkdir`, `doCopy`, `doMove`, `doRename`, `doRm` | Change how the drive is changed |
| `doZip`, `doUnzip` | Change how archives are made and extracted |
| `doSignedUrl` | Optional; return a sharing link. Without it `signedUrl()` throws `MethodNotImplemented` |
| `driveRoot` | Address another drive root, such as `/users/{id}/drive`; `itemPath()` builds on it |
| `graphHost` | Use another Graph host than `fs.onedrive.graph_endpoint` for this provider: it returns the client's `baseUrl` and the `customHosts` that get the token |
| `requestLog` | Change what `debug: true` logs: it returns the Graph client middleware that writes one `debug` line per request |
| `resolve` | Change how the Graph client or credential is built |

Helpers the hooks are built from, for your own hooks:

| Helper | What it does |
| --- | --- |
| `driveRoot()`, `itemPath(path)` | Graph path of the drive and of an item, with every segment encoded |
| `getItem(path, select)` | The drive item (`IDriveItem`), or `undefined` when Graph answers 404 |
| `isGraphStatus(err, status)` | Whether an error of `this.Client` is a Graph answer with that HTTP status, for hooks that call the client directly |
| `STAT_FIELDS` | The `select` list `doStat()` reads; pass it to `getItem()` when you need the same fields |
| `isDriveItem(value)` | Narrows `stat().AdditionalData`, typed `unknown`, to an `IDriveItem`, for example to read its `id` or `eTag` |
| `store(path, source, exclusive, ifMatch?)` | Stores content with one `PUT` or an upload session |
| `waitForOperation(monitorUrl, failure)` | Waits for a Graph action that runs in the background, such as a copy |

### Change how an operation works

Override the hook of the operation; the public methods are final, and the base constructor throws `InvalidOperation` for a subclass that overrides one. Import the module of the subclass before `fsService` resolves, so `@Injectable('fs')` has run.

`driveRoot()` decides which drive every operation addresses. This subclass uses the OneDrive of one user. `@OptionsSchema()` declares its own key only: the checks and defaults of `fsOneDrive` are inherited, and an entry without `user` fails the boot.

```ts sample
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsOneDrive, IOnedriveConfig } from '@spinajs/fs-onedrive';

export interface IUserDriveConfig extends IOnedriveConfig {
  /** Object id or user principal name. */
  user: string;
}

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({
  type: 'object',
  required: ['user'],
  properties: { user: { type: 'string', minLength: 1 } },
})
export class fsUserDrive extends fsOneDrive {
  constructor(public Options: IUserDriveConfig) {
    super(Options);
  }

  protected driveRoot(): string {
    return `/users/${encodeURIComponent(this.Options.user)}/drive`;
  }
}
```

A `doX` hook changes one operation. Call `super` to keep what the base class does:

```ts sample
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsOneDrive } from '@spinajs/fs-onedrive';

@Injectable('fs')
@PerInstanceCheck()
export class fsLoggedDrive extends fsOneDrive {
  protected async doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    await super.doWrite(path, data, encoding);
    this.Logger.info({ path, provider: this.Name }, 'Stored ${path} in ${provider}');
  }
}
```

Select the subclass in the provider entry:

```ts
{
  service: 'fsLoggedDrive',
  name: 'sharepoint-documents',
  provider: 'fs-temp',
  tenantId: process.env.AZURE_TENANT_ID,
  clientId: process.env.AZURE_CLIENT_ID,
  clientSecret: process.env.AZURE_CLIENT_SECRET,
  drive: process.env.SHAREPOINT_DRIVE_ID,
}
```

### Change the Graph cloud or token

For a national cloud, set the sign-in host and the Graph host in `fs.onedrive.aad_endpoint` and `fs.onedrive.graph_endpoint`, and redeclare the token scope in a subclass:

```ts sample
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsOneDrive } from '@spinajs/fs-onedrive';

// config: fs.onedrive = { aad_endpoint: 'https://login.microsoftonline.us/', graph_endpoint: 'https://graph.microsoft.us/' }
@Injectable('fs')
@PerInstanceCheck()
export class fsOneDriveUsGov extends fsOneDrive {
  protected static readonly GRAPH_SCOPE: string = 'https://graph.microsoft.us/.default';
}
```

The `fs.onedrive` section applies to every OneDrive provider of the app. For different clouds per provider, override `resolve()` and replace `this.Client`.

`super.resolve()` still constructs a `ClientSecretCredential`, so `tenantId`, `clientId` and `clientSecret` must stay set. For a credential without a client secret (managed identity, certificate), extend `fs` from `@spinajs/fs` directly.

```ts sample
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsOneDrive, IOnedriveConfig } from '@spinajs/fs-onedrive';
import { AzureAuthorityHosts, ClientSecretCredential } from '@azure/identity';
import { Client } from '@microsoft/microsoft-graph-client';

export interface IGovOnedriveConfig extends IOnedriveConfig {
  graphUrl: string;
}

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({
  type: 'object',
  required: ['graphUrl'],
  properties: { graphUrl: { type: 'string', format: 'uri' } },
})
export class fsOneDriveGov extends fsOneDrive {
  constructor(public Options: IGovOnedriveConfig) {
    super(Options);
  }

  public async resolve() {
    await super.resolve();

    this.OneDriveCredentials = new ClientSecretCredential(this.Options.tenantId, this.Options.clientId, this.Options.clientSecret, {
      authorityHost: AzureAuthorityHosts.AzureGovernment,
    });

    const scope = `${this.Options.graphUrl}.default`;

    this.Client = Client.initWithMiddleware({
      baseUrl: this.Options.graphUrl,
      authProvider: {
        getAccessToken: async () => (await this.OneDriveCredentials.getToken(scope))?.token ?? '',
      },
    });

    this.Logger.info({ provider: this.Name, url: this.Options.graphUrl }, 'OneDrive provider ${provider} uses ${url}');
  }
}
```

The entry sets `service: 'fsOneDriveGov'` and `graphUrl: 'https://graph.microsoft.us/'`. The file operations use the replaced client. The request log of `debug: true` belongs to the client `super.resolve()` built, so the requests of this one are not logged.

## Important behaviour

- `fsService` matches `service` against `constructor.name`. A minifier that renames classes breaks the match; keep class names in production builds.
- Each subclass needs its own `@Injectable('fs')`: it registers the class when the decorator runs, and is not inherited. Without it boot fails with `ResolveException: Type <service> not registered`.
- The subclass keeps the `@PerInstanceCheck()` lifetime of `fsOneDrive`, also with its own `@Logger()`, `@Autoinject()` or `@Config()` members. Do not add `@Singleton()`: two entries would then share one instance and one set of `Options`.
- `TempFs` is looked up lazily from `fs-temp`. An override of `resolve()` that skips `super.resolve()` leaves `Client` and `OneDriveCredentials` unset.
- Middlewares apply to the subclass unchanged: access guards and auditing middlewares from `@spinajs/fs` run around its public methods. Calls your hooks make to other public methods of the same provider run inside the action frame and skip them.

## Best practices

- Override only the hooks whose behaviour you change, and call `super` for the rest.
- Build Graph paths with `itemPath()` (`/drives/{drive}/root:/{path}:`, every segment encoded) so one class serves several drives, one provider entry per drive.
- Look items up with `getItem()`: it returns `undefined` for a Graph `404` and rejects with `IOFail` for every other error.
- Stage local files in `TempFs`, so the temp cleanup strategy of `@spinajs/fs` removes them.

## Patterns and antipatterns

```ts
// Don't: the subclass is never registered, fsService cannot find 'fsLoggedDrive'
export class fsLoggedDrive extends fsOneDrive {
  protected async doWrite(path: string, data: string | Uint8Array) { /* ... */ }
}

// Do: register the subclass under the fs key
@Injectable('fs')
@PerInstanceCheck()
export class fsLoggedDrive extends fsOneDrive {
  protected async doWrite(path: string, data: string | Uint8Array) { /* ... */ }
}
```

```ts
// Don't: Client and TempFs stay undefined
public async resolve() {
  this.Client = Client.initWithMiddleware({ authProvider });
}

// Do: let the base build its state first, then replace what you need
public async resolve() {
  await super.resolve();
  this.Client = Client.initWithMiddleware({ authProvider });
}
```

## Examples

### Archive monthly invoices without overwriting

```ts sample
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fs, FileSystem, IFsUploadOptions } from '@spinajs/fs';
import { fsOneDrive } from '@spinajs/fs-onedrive';

// Every upload to the archive is exclusive: an invoice already there rejects with ResourceDuplicated.
@Injectable('fs')
@PerInstanceCheck()
export class fsOneDriveArchive extends fsOneDrive {
  protected async doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions): Promise<void> {
    await super.doUpload(srcPath, destPath, { ...options, exclusive: true });
  }
}

// config: { service: 'fsOneDriveArchive', name: 'invoice-archive', provider: 'fs-temp', tenantId, clientId, clientSecret, drive }
export class InvoiceArchiver {
  @FileSystem('invoice-archive')
  protected Archive: fs;

  @FileSystem('fs-local')
  protected Local: fs;

  public async archive(month: string, invoiceFiles: string[]): Promise<void> {
    for (const file of invoiceFiles) {
      await this.Archive.upload(this.Local.resolvePath(`invoices/${month}/${file}`), `Invoices/${month}/${file}`);
    }
  }
}
```

## Related

- [OneDrive provider](01-onedrive-provider.md): configuration keys and the boot flow the subclass inherits.
- [`@spinajs/fs`](../fs/README.md): the full `fs` contract, `fsService`, [`FsMiddleware`](../fs/07-middlewares.md) and the temp provider.
- [`@spinajs/fs-s3`](../fs-s3/README.md): another remote provider on the same hooks.
