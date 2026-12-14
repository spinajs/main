# Check upload and download routes by file path

Answer a refused upload or download with 403 before any file is copied or read. The routes check the same `fs:*` permissions as the file actions, on the same refs, so the route and the filesystem never disagree. The uploader becomes the file's owner, and only the owner may download, delete or share it.

## When to use

- Users upload attachments and download them later through your API.
- A refused upload must answer 403, not 500, and must not leave a copied file behind.
- A route serves a file named in the URL, and the caller must hold a permission on that file, not on "some file".

## What you need

- Packages: `@spinajs/authz-fs`, `@spinajs/authz-http`, `@spinajs/http`, `@spinajs/fs`
- Signed-in callers: `@spinajs/authn` and `@spinajs/authz-http` set the principal of the request ([Protecting routes](../../authz-http/01-protecting-routes.md)).
- The `fs_acl` table, for the owner rows ([File ACL](../03-file-acl.md#schema)).

## Steps

1. Check the `attachments` filesystem, stamp owners, and grant the role: any user may add a file, its owner may do the rest. Add `AuthzUploadMiddleware` to the upload middlewares, after `FileInfoMiddleware`.

```ts
// src/config/attachments.ts
import { join } from 'node:path';

const attachments = [{ type: 'fs', id: 'attachments' }];

export default {
  fs: {
    providers: [{ service: 'fsNative', name: 'attachments', basePath: join(process.cwd(), 'data', 'attachments') }],
  },
  http: {
    upload: { middlewares: ['FileInfoMiddleware', 'AuthzUploadMiddleware'] },
  },
  authz: {
    models: ['RbacModel'],
    fs: {
      attachments: { mode: 'enforce', stampOwner: true },
    },
    rbac: {
      defaultRoles: ['user'],
      roles: {
        user: {
          grants: [
            { permission: 'fs:write', on: attachments },
            { permission: 'fs:read', relation: 'owner', on: attachments },
            { permission: 'fs:delete', relation: 'owner', on: attachments },
            { permission: 'fs:share', relation: 'owner', on: attachments },
          ],
        },
      },
    },
  },
};
```

2. Store uploads in `attachments`. `AuthzUploadMiddleware` checks `fs:write` on the stored name before the uploader copies the file.
3. Guard the routes that name a file with `@Access` and `fromFsPath`. `fromFsPath('attachments', 'file')` turns the url parameter `file` into the ref `{ type: 'file', id: 'attachments:<file>' }`, normalised as the provider normalises it.

```ts sample
import { fromFsPath } from '@spinajs/authz-fs';
import { Access } from '@spinajs/authz-http';
import { getFs } from '@spinajs/fs';
import { BaseController, BasePath, Del, File, FileResponse, Get, IUploadedFile, Ok, Param, Post } from '@spinajs/http';

const attachment = fromFsPath('attachments', 'file');

@BasePath('attachments')
export class AttachmentsController extends BaseController {
  /** POST /attachments/upload  multipart: "file" */
  @Post('upload')
  public upload(@File({ required: true, maxFileSize: 20 * 1024 * 1024, fs: 'attachments' }) file: IUploadedFile) {
    return new Ok({ id: file.BaseName, name: file.Name });
  }

  /** GET /attachments/<id from the upload answer> */
  @Get(':file')
  @Access('fs:read', { resource: attachment })
  public download(@Param() file: string) {
    return new FileResponse({ provider: 'attachments', path: file });
  }

  @Del(':file')
  @Access('fs:delete', { resource: attachment })
  public async remove(@Param() file: string) {
    await getFs('attachments').rm(file);
    return new Ok();
  }
}
```

4. Try it as two users:

```sh
curl -b alice.txt -F file=@contract.pdf localhost:3000/attachments/upload   # 200 {"id":"6c1f...","name":"contract.pdf"}
curl -b alice.txt localhost:3000/attachments/6c1f...                        # 200, the file
curl -b bob.txt   localhost:3000/attachments/6c1f...                        # 403, bob is not the owner
curl -b bob.txt -X DELETE localhost:3000/attachments/6c1f...                # 403
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant R as Route with Access
  participant A as AuthzService
  participant P as Provider attachments
  participant M as AuthzFsMiddleware
  C->>R: GET /attachments/6c1f
  R->>A: check fs:read on file attachments:6c1f
  A-->>R: conditional, needs the owner relation
  R->>A: check again with the row from FsResourceAdapter
  A-->>R: allowed, the caller has the owner row
  R->>P: FileResponse reads the file
  P->>M: before(ctx) checks fs:read again
  P-->>C: 200 with the file
```

- The upload is checked twice. `AuthzUploadMiddleware` checks before the copy and gives the 403; `AuthzFsMiddleware` checks the copy itself, and after it stamps the uploader as the owner. Without the upload middleware a refused copy reaches the client as 500.
- The owner grant is a relation grant, so a check on the bare ref is conditional. `@Access` settles it on the row that `FsResourceAdapter.load()` builds without IO, and `FsAclRelation` looks the owner row up in `fs_acl`.
- `FileResponse` and `rm` run through the provider, so `AuthzFsMiddleware` checks them again with the request's principal. The route check answers early with a clean 403; the filesystem check holds for code that reaches the file another way.

Details: [Uploads and routes](../06-uploads-and-routes.md), [Resource extractors](../../authz-http/02-resource-extractors.md).

## Variations

- **Share a download link.** On a provider with a URL signer (S3), `signedUrl` checks `fs:share` and caps the link's lifetime: the asked `until`, else `authz.fs.<name>.signedUrl.defaultTtlSeconds` (900), never past `maxTtlSeconds` ([Signed URLs](../02-checks-on-file-actions.md#signed-urls)).

```ts sample
import { getFs } from '@spinajs/fs';
import { DateTime } from 'luxon';

export function linkFor(file: string): Promise<string> {
  return getFs('attachments').signedUrl(file, { until: DateTime.now().plus({ minutes: 10 }) });
}
```

- **Nested paths in the URL.** An Express 5 wildcard parameter (`*path`) arrives as an array of segments; `fromFsPath` joins them with `/` and answers 400 for a `..`, empty or `/`-holding segment.
- **Another domain.** When `authz.fs.attachments.domain` names a domain, give `@Access` the same `domain` option, so the route checks in the domain the filesystem checks in.
- **Only uploads of some routes.** Instead of `http.upload.middlewares`, list `AuthzUploadMiddleware` in a route's own `middlewares`, after any middleware that renames the file: the check uses the final `BaseName`.

## Pitfalls

- **Keep `__file_upload_default_provider__` off.** It is the temporary upload directory, not a user's file space. An upload route without `fs` stores there, and an `authz.fs` entry for it would check those uploads against grants nobody has.
- **A plain `fs:write` on the filesystem lets a user overwrite any file whose name they know.** Uploads get random names, which keeps this safe here. For names users choose, scope the grant to a folder per user ([Give every user a private folder](01-private-folder-per-user.md)).
- **`@Access` without `fromFsPath` checks the type-level ref** `{ type: 'fs' }`, which answers "may the caller read some file". Always pass the resource extractor on routes that name a file.
- **A per-tenant provider gives 403 or a config error.** On `fsTenant` no relation grant holds, and `AuthzUploadMiddleware` throws `AuthzConfigError` in `audit` and `enforce` ([ACL store](../07-acl-store.md#important-behaviour)).

## See also

- [Uploads and routes](../06-uploads-and-routes.md)
- [Checks on file actions](../02-checks-on-file-actions.md)
- [Accept and store file uploads](../../http/recipes/04-accept-file-uploads.md)
- [Serve files and generated downloads](../../http/recipes/05-serve-files-and-downloads.md)
- [Share a file with a time-limited link](../../fs/recipes/07-signed-links.md)
- [Share a folder with a user or a team for a set time](02-share-a-folder.md)
