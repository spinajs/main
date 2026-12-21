# The user's OneDrive

`fsUserOneDrive` is an `fs` provider that acts for the signed-in user. A path names a file in that user's own OneDrive (`/me/drive` of Microsoft Graph), so one path is a different file for each user.

## When to use it

| You want to | Use |
| --- | --- |
| Save to or read from the OneDrive of the person who uses the app | `fsUserOneDrive` |
| Let an external tool with a user's API token work with that user's files | `fsUserOneDrive` |
| Keep the application's own files in one drive or SharePoint library | [`fsOneDrive`](../fs-onedrive/01-onedrive-provider.md) |
| Work with files in a job, a queue consumer or a command | [`fsOneDrive`](../fs-onedrive/01-onedrive-provider.md): a job has no signed-in user |

## Configuration

The provider entry in `fs.providers`, typed by `IUserOnedriveConfig`:

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `service` | `string` | none, required | `'fsUserOneDrive'` |
| `name` | `string` | none, required | The name for `getFs()` and `@FileSystem()` |
| `oidcProvider` | `string` | none, required | Key of the provider in `authn.oidc.providers` whose stored tokens reach Graph. Not `provider`: that key names another file provider |
| `simpleUploadLimit`, `uploadFragmentSize` | | | As for [`fsOneDrive`](../fs-onedrive/01-onedrive-provider.md#configuration) |
| `debug` | `boolean` | `false` | The Graph client prints each request URL to the console. The URLs hold the paths and names of the users' private files: keep it off in production |

Boot fails with `InvalidOption` when `oidcProvider` is missing, and when the entry has a `tenantId`, `clientId`, `clientSecret` or `drive`: the user's token and drive are used, never the application's. Whether `oidcProvider` exists and has an `access` block shows on the first operation. It then rejects with `InvalidArgument`, or with `InvalidOperation` when no login provider has an `access` block.

The app also needs a file provider named `fs-temp`, and the stored provider tokens of `@spinajs/authn-oidc` ([Provider tokens](../authn-oidc/16-provider-tokens.md)). `fs.onedrive.graph_endpoint` applies as for `fsOneDrive`.

## Scopes

| Operation | Scope |
| --- | --- |
| `read`, `readStream`, `download`, `hash`, `metadata`, `exists`, `dirExists`, `isDir`, `hasEntries`, `stat`, `list`, `zip`, `unzip`, `copy` to another provider | `Files.Read` |
| `write`, `writeStream`, `upload`, `append`, `mkdir`, `rm`, `rename`, `move`, `copy` within the drive, `zip` with this drive as the destination | `Files.ReadWrite` |

List both in the `access` block of the login provider. `Files.ReadWrite` does not count as `Files.Read`: the scopes are compared by name. Put `Files.ReadWrite` in `incrementalScopes` to ask for it only when a user first saves a file. A scope in neither list rejects with `InvalidArgument`.

## Consent

When the user has not granted the scope, or the grant is gone at Microsoft, the operation rejects with `ConsentRequired` of `@spinajs/authn-oidc`. It is not wrapped in `IOFail`, so an HTTP route answers 409 and the page can send the user to `consent_url`:

```json
{ "status": 409, "code": "consent_required", "details": { "consent_url": "/auth/oidc/m365/consent?scopes=Files.ReadWrite", "provider": "m365", "missing_scopes": ["Files.ReadWrite"] } }
```

`writeStream()` asks for the token only after the stream has ended, because the content is staged first. A missing grant then comes as the `'error'` event of the stream. Call `list('')` or another reading operation first when you want to know earlier; it checks `Files.Read` only.

`zip()` of a local, FTP or S3 provider, or of `fsOneDrive`, with the user's drive as the destination passes `ConsentRequired` on only with a version of `@spinajs/fs` whose `zip()` lets exceptions of the destination through. Earlier versions reject with an `IOFail` that has it as `inner`.

```ts sample
import { ConsentRequired } from '@spinajs/authn-oidc';
import { getFs } from '@spinajs/fs';

/** The address where the user can grant access, or null when the file is saved. */
export async function saveOrAsk(path: string, content: string): Promise<string | null> {
  try {
    await getFs('my-files').write(path, content);
    return null;
  } catch (err) {
    if (err instanceof ConsentRequired) return err.consentUrl;
    throw err;
  }
}
```

## Who an operation acts for

The user is `currentPrincipal()` of `@spinajs/authz` at the moment the operation is called.

| Caller | Result |
| --- | --- |
| A signed-in user | That user's OneDrive |
| An API token of a user, or an agent that acts for a user | That user's OneDrive, and nobody else's |
| An anonymous request, a service, a background job, a queue consumer, a CLI command | `ProviderTokensRefused` (403) |
| An administrator who impersonates a user | `ProviderTokensRefused` (403) |

These are the rules of `principalIdentity()` in `@spinajs/authn-oidc`, so they are the same for `@spinajs/msgraph`.

**A user's API token reaches that user's OneDrive.** The provider does not look at the scope of the API token. Check the permission in the route, or add an [`FsMiddleware`](../fs/07-middlewares.md) that does.

## How it works

1. A file operation is called. The provider reads the current principal before any middleware runs.
2. The operation gets a `UserCall`: the identity, the login provider and the scope. It lives as long as the operation, also while a stream or an upload goes on after the method returned.
3. Each Graph request asks `ProviderTokens` for the access token of that identity. A token that runs out in the middle of an operation is replaced by a fresh one of the same user.
4. When Graph answers 401, the stored access token is dropped and the request is sent once more with a fresh one. When that is refused too, the operation rejects with `ConsentRequired`.

One provider instance serves all users at the same time. It keeps no token, drive id or item id.

## Important behaviour

- **Every operation picks its user anew.** An event handler of a stream that calls the provider acts for the principal that is current in the handler, not for the user who opened the stream.
- **A copy into the user's drive is several operations.** When another provider copies or moves a file here, the check of the destination and the upload each read the current principal. Await the copy before the request changes its user.
- **Copies between drives go through `fs-temp`.** `copy()` and `move()` to or from another provider, such as an `fsOneDrive` entry, download the file with the access of one side and upload it with the access of the other. Only a copy within the user's own drive is done by Microsoft.
- **Temp files are not per user.** Downloads and staged streams of all users lie in one `fs-temp` under random names. The caller of `download()` removes the file; the cleanup of `fs-temp` removes the rest.
- **`ScopedPaths` is `true`.** A store that keeps files by provider name and path must refuse this provider, because one path means a different file for each user.
- **A subclass works on files through `runAction()`.** Its own public methods get a user only there. A Graph request outside of it fails with `InvalidOperation`.
- **The rest is `fsOneDrive`.** Upload sessions, conflicts, retries and what is not supported are described in [OneDrive provider](../fs-onedrive/01-onedrive-provider.md#operations).

## Related

- [Provider tokens](../authn-oidc/16-provider-tokens.md): the `access` block, the store and the refresh rules.
- [Extending the provider](../fs-onedrive/02-extending-the-provider.md): the hooks a subclass can change.
