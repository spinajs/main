# Extending the provider

`fsOneDrive` handles configuration, credentials and the Graph client; it implements no file operation. Subclass it to add the operations your app needs, or to point the client at another Graph cloud, and select the subclass with the `service` key of the provider entry.

Use this when you need OneDrive or SharePoint files today. The `doX` hooks you do not override keep throwing `MethodNotImplemented`.

## How it works

1. You declare `class MyDrive extends fsOneDrive` and decorate it with `@Injectable('fs')` and `@PerInstanceCheck()`. `@Injectable('fs')` adds the class to the `fs` list when its module is imported; without it the subclass is not registered.
2. You set `service: 'MyDrive'` on the provider entry in `fs.providers`. `fsService` matches it against the class `name` of every type registered under `fs`.
3. `fsService` resolves `MyDrive` with the entry as constructor argument. The inherited constructor stores it in `Options`.
4. `MyDrive.resolve()` runs. When you do not override it, `fsOneDrive.resolve()` builds `OneDriveCredentials` and `Client`; `TempFs` is looked up lazily on first use. When you override it, call `super.resolve()` first.
5. Your overridden `doX` hooks use `this.Client` (an authenticated Graph client) and `this.Options` (the entry, including your own keys).
6. `fsService` publishes the instance under `name`. Callers reach it through `getFs()` or `@FileSystem()` without knowing the subclass; the registered [middlewares](../fs/07-middlewares.md) run around its public methods.

`fsOneDrive` stays registered next to your subclass. Entries with `service: 'fsOneDrive'` keep getting the base class.

## Configuration

The subclass reads the same keys as `fsOneDrive` ([OneDrive provider: Configuration](01-onedrive-provider.md#configuration)). Only `service` changes.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `fs.providers[].service` | `string` | none | class name of your subclass | Selects the subclass for this entry |
| `fs.providers[].drive` | `string` | none | Graph drive id | `driveRoot()` and `itemPath()` build `/drives/{drive}/...` paths from it |
| `fs.providers[].<your key>` | any | none | any | Extra keys land in `Options`; extend `IOnedriveConfig` to type them |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `fsOneDrive` subclass | `fs` key, registered by `@Injectable('fs')` at import; `@PerInstanceCheck()` keyed on `name` | `fsOneDrive` | Any `fs` provider | Override the protected `doX` hooks you need; select with `service: '<ClassName>'` |
| Graph connection in `resolve()` | Protected fields `Client`, `OneDriveCredentials`, `TempFs` | `ClientSecretCredential` + `Client.initWithMiddleware()` against `fs.onedrive.graph_endpoint` | none shipped | Override `resolve()`, call `super.resolve()`, reassign `this.Client` |

What a subclass can override:

| Member | Override to |
| --- | --- |
| `doRead`, `doReadStream`, `doWrite`, `doWriteStream`, `doAppend` | Read and write file content through `/drives/{drive}/root:/{path}:/content` |
| `doExists`, `doDirExists`, `doIsDir`, `doStat`, `doList` | Query item metadata and folder children |
| `doMkdir`, `doRm`, `doRename`, `doCopy`, `doMove` | Manage items |
| `doDownload`, `doUpload` | Move files between the local disk and the drive; `TempFs` is the staging area for `doDownload`. `doUpload` receives `options.exclusive` |
| `resolvePath`, `tmppath`, `doZip`, `doUnzip` | Required by `hash()`, `metadata()` and the zip helpers of `@spinajs/fs` |
| `doSignedUrl` | Optional; return a sharing link. Without it `signedUrl()` throws `MethodNotImplemented` |
| `driveRoot` | Address another drive root, such as `/users/{id}/drive`; `itemPath()` builds on it |
| `resolve` | Change how the Graph client or credential is built |

### OneDrive provider: implement file operations

Override the hooks of the operations you call; the public methods are final, and the base constructor throws `InvalidOperation` for a subclass that overrides one. The class below implements reading, writing, listing, folder creation, deletion and download for one drive. Import its module before `fsService` resolves, so `@Injectable('fs')` has run.

```ts sample
import { basename, extname } from 'node:path';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsOneDrive } from '@spinajs/fs-onedrive';
import { GraphError, ResponseType } from '@microsoft/microsoft-graph-client';

@Injectable('fs')
@PerInstanceCheck()
export class fsOneDriveFiles extends fsOneDrive {
  protected async doRead(path: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    const body: ArrayBuffer = await this.Client.api(`${this.itemPath(path)}/content`).responseType(ResponseType.ARRAYBUFFER).get();
    const data = Buffer.from(body);
    return encoding ? data.toString(encoding) : data;
  }

  // Graph accepts a single PUT up to 4 MB; larger files need an upload session.
  protected async doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    const body = typeof data === 'string' ? Buffer.from(data, encoding) : Buffer.from(data);
    await this.Client.api(`${this.itemPath(path)}/content`).put(body);
  }

  protected async doExists(path: string): Promise<boolean> {
    try {
      await this.Client.api(this.itemPath(path)).select('id').get();
      return true;
    } catch (err) {
      if (err instanceof GraphError && err.statusCode === 404) {
        return false;
      }
      throw err;
    }
  }

  protected async doList(path: string): Promise<string[]> {
    const page: { value: { name: string }[] } = await this.Client.api(`${this.itemPath(path)}/children`).select('name').get();
    return page.value.map((x) => x.name);
  }

  protected async doMkdir(path: string): Promise<void> {
    const parent = path.replace(/\/+$/, '').split('/').slice(0, -1).join('/');
    await this.Client.api(`${this.itemPath(parent)}/children`).post({
      name: basename(path),
      folder: {},
      '@microsoft.graph.conflictBehavior': 'replace',
    });
  }

  protected async doRm(path: string): Promise<void> {
    await this.Client.api(this.itemPath(path)).delete();
  }

  protected async doDownload(path: string): Promise<string> {
    const local = this.tmpname(extname(path));
    await this.TempFs.write(local, (await this.doRead(path)) as Buffer);
    return this.TempFs.resolvePath(local);
  }
}
```

Select it in the provider entry:

```ts
{
  service: 'fsOneDriveFiles',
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
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsOneDrive, IOnedriveConfig } from '@spinajs/fs-onedrive';
import { AzureAuthorityHosts, ClientSecretCredential } from '@azure/identity';
import { Client } from '@microsoft/microsoft-graph-client';

export interface IGovOnedriveConfig extends IOnedriveConfig {
  graphUrl: string;
}

@Injectable('fs')
@PerInstanceCheck()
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
      debugLogging: this.Options.debug,
      authProvider: {
        getAccessToken: async () => (await this.OneDriveCredentials.getToken(scope))?.token ?? '',
      },
    });

    this.Logger.info(`OneDrive provider ${this.Name} uses ${this.Options.graphUrl}`);
  }
}
```

The entry sets `service: 'fsOneDriveGov'` and `graphUrl: 'https://graph.microsoft.us/'`. Add the file operations of the section above to the same subclass to read and write files in that cloud.

## Important behaviour

- `fsService` matches `service` against `constructor.name`. A minifier that renames classes breaks the match; keep class names in production builds.
- Each subclass needs its own `@Injectable('fs')`: it registers the class when the decorator runs, and is not inherited. Without it boot fails with `ResolveException: Type <service> not registered`.
- Repeat `@PerInstanceCheck()` on the subclass. The container takes the lifetime from the nearest class with its own DI metadata, so a property decorator on the subclass (`@Logger()`, `@Autoinject()`, `@Config()`) resets it to singleton. Two entries with different `name`s then share one instance and one set of `Options`.
- The inherited `hash()` and `metadata()` call `resolvePath()` and expect a local path. A subclass that leaves `resolvePath()` unimplemented keeps them throwing `MethodNotImplemented`.
- `TempFs` is looked up lazily from `fs-temp`. An override of `resolve()` that skips `super.resolve()` leaves `Client` and `OneDriveCredentials` unset.
- Middlewares apply to the subclass unchanged: access guards and auditing middlewares from `@spinajs/fs` run around its public methods. Calls your hooks make to other public methods of the same provider run inside the action frame and skip them.

## Best practices

- Implement the hooks your callers use and leave the rest to the base class: a call to a missing hook fails loudly with `MethodNotImplemented`.
- Build Graph paths with `itemPath()` (`/drives/{drive}/root:/{path}:`, every segment encoded) so one class serves several drives, one provider entry per drive.
- Map Graph `404` (`GraphError.statusCode`) to `false` in `doExists()`, `doDirExists()` and `doIsDir()`, and rethrow every other error.
- Stage downloads in `TempFs`, so the temp cleanup strategy of `@spinajs/fs` removes them.

## Patterns and antipatterns

```ts
// Don't: the subclass is never registered, fsService cannot find 'fsOneDriveFiles'
export class fsOneDriveFiles extends fsOneDrive {
  protected async doRead(path: string) { /* ... */ }
}

// Do: register the subclass under the fs key
@Injectable('fs')
@PerInstanceCheck()
export class fsOneDriveFiles extends fsOneDrive {
  protected async doRead(path: string) { /* ... */ }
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

### Archive monthly invoices to a SharePoint library

```ts sample
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fs, FileSystem } from '@spinajs/fs';
import { fsOneDrive } from '@spinajs/fs-onedrive';

@Injectable('fs')
@PerInstanceCheck()
export class fsOneDriveArchive extends fsOneDrive {
  protected async doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    const body = typeof data === 'string' ? Buffer.from(data, encoding) : Buffer.from(data);
    await this.Client.api(`${this.itemPath(path)}/content`).put(body);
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
      const pdf = await this.Local.read(`invoices/${month}/${file}`);
      await this.Archive.write(`Invoices/${month}/${file}`, pdf as Buffer);
    }
  }
}
```

## Related

- [OneDrive provider](01-onedrive-provider.md): configuration keys and the boot flow the subclass inherits.
- [`@spinajs/fs`](../fs/README.md): the full `fs` contract, `fsService`, [`FsMiddleware`](../fs/07-middlewares.md) and the temp provider.
- [`@spinajs/fs-s3`](../fs-s3/README.md): a complete remote provider to model the remaining operations on.
