# Accept uploads and store the files in S3

Let users attach files to a record, check each file by its content, keep the bytes in an S3 bucket and the metadata in your database, and hand downloads out as short-lived signed links so the files never pass through your server twice. The code names a file provider, not S3: switching to local disk in development is a config change.

## When to use

- Users attach documents or images to records (tickets, contracts, profiles) and the files belong in object storage.
- Downloads should come straight from the bucket, and only for callers allowed to see the record.
- Development and tests should run without AWS.

## What you need

- Packages: `@spinajs/http`, `@spinajs/fs`, `@spinajs/fs-s3`, `@spinajs/orm` with a driver, `@spinajs/authz-http`, `luxon`
- A bucket and credentials that may put, head and get objects in it.
- The permissions `ticket:read` and `ticket:update` in `authz.permissions`, granted by a role, as in [Build a REST API for one resource](01-build-a-rest-api.md).
- For checks by content, `exiftool` on the server: `FileInfoMiddleware` runs it ([File metadata](../fs/10-file-metadata.md)).

## Steps

1. Import `@spinajs/fs-s3` in the app entry, so `fsS3` registers itself, and configure the providers. `fsS3` keeps one bucket; its `signer` creates the download links. `fs.defaultProvider` must be set or `fsService` does not boot.

```ts
// src/config/files.ts
export default {
  fs: {
    defaultProvider: 'local',
    s3: {
      config: {
        region: 'eu-central-1',
        credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY },
      },
    },
    providers: [
      { service: 'fsNative', name: 'local', basePath: './data' },
      { service: 'fsS3', name: 'attachments', bucket: 'acme-ticket-attachments', signer: { service: 'S3UrlSigner' } },
    ],
  },
  http: {
    upload: {
      // every upload route: content-based file info, refused above 25 MB
      middlewares: ['FileInfoMiddleware', { service: 'FileValidationMiddleware', options: { size: { max: 25 * 1024 * 1024 } } }],
    },
  },
};
```

```ts
// src/config/files.dev.ts: the same provider name on local disk, no AWS in development
export default {
  fs: {
    providers: [
      { service: 'fsNative', name: 'local', basePath: './data' },
      { service: 'fsNative', name: 'attachments', basePath: './data/attachments' },
    ],
  },
};
```

2. Keep one row per stored file, so you know which record it belongs to and what the client called it:

```ts sample
import { Connection, CreatedAt, Model, ModelBase, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';

@Connection('default')
@Model('ticket_attachments')
export class TicketAttachment extends ModelBase<TicketAttachment> {
  @Primary()
  public Id: number;

  public TicketId: number;

  /** Object key in the provider: the random name the upload got, never the client's file name. */
  public FileKey: string;

  public FileName: string;

  public Size: number;

  public MimeType: string;

  @CreatedAt()
  public CreatedAt: DateTime;
}
```

3. Take the upload and hand out downloads. The file argument's options check each file and copy it to the `attachments` provider; the download route checks the caller, then redirects to a link valid for five minutes.

```ts sample
import { Access, fromParam } from '@spinajs/authz-http';
import { FileSystem, fs } from '@spinajs/fs';
import { BaseController, BasePath, Files, FileTypeEnum, FileValidationMiddleware, Get, Ok, Param, Post, Redirect } from '@spinajs/http';
import type { IUploadedFile } from '@spinajs/http';
import { Connection, CreatedAt, Model, ModelBase, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';

@Connection('default')
@Model('ticket_attachments')
export class TicketAttachment extends ModelBase<TicketAttachment> {
  @Primary()
  public Id: number;

  public TicketId: number;

  public FileKey: string;

  public FileName: string;

  public Size: number;

  public MimeType: string;

  @CreatedAt()
  public CreatedAt: DateTime;
}

@BasePath('tickets')
export class TicketAttachmentsController extends BaseController {
  @FileSystem('attachments')
  protected Attachments: fs;

  /** POST /tickets/7/attachments  multipart: "files" = PDF or image, up to 10 MB each */
  @Post(':id/attachments')
  @Access('ticket:update', { resource: fromParam('id', 'ticket') })
  public async attach(
    @Param() id: number,
    @Files({
      required: true,
      maxFileSize: 10 * 1024 * 1024,
      fileInfo: true,
      fs: 'attachments',
      middlewares: [{ service: FileValidationMiddleware, options: { types: [FileTypeEnum.pdf, FileTypeEnum.png, FileTypeEnum.jpg] } }],
    })
    files: IUploadedFile[],
  ) {
    const saved: TicketAttachment[] = [];
    for (const file of files) {
      saved.push(
        await TicketAttachment.create({
          TicketId: id,
          FileKey: file.BaseName,
          FileName: file.Name,
          Size: file.Size,
          MimeType: file.Info?.MimeType ?? 'application/octet-stream',
        }),
      );
    }
    return new Ok(saved.map((attachment) => attachment.dehydrate()));
  }

  /** GET /tickets/7/attachments/12: 302 to a signed S3 link */
  @Get(':id/attachments/:attachment')
  @Access('ticket:read', { resource: fromParam('id', 'ticket') })
  public async download(@Param() id: number, @Param() attachment: number) {
    const row = await TicketAttachment.where({ Id: attachment, TicketId: id }).firstOrFail();
    const url = await this.Attachments.signedUrl(row.FileKey, { until: DateTime.now().plus({ minutes: 5 }) });
    return new Redirect(url);
  }
}
```

4. Try it:

```sh
curl -b jar.txt -F files=@photo.jpg -F files=@invoice.pdf localhost:3000/tickets/7/attachments
# 200 [{"Id":1,"TicketId":7,"FileKey":"6c1f...","FileName":"photo.jpg","Size":48211,"MimeType":"image/jpeg"}, ...]
curl -b jar.txt -F files=@setup.exe localhost:3000/tickets/7/attachments
# 400: the content is not one of the allowed types
curl -b jar.txt -i localhost:3000/tickets/7/attachments/1
# 302 Location: https://acme-ticket-attachments.s3.eu-central-1.amazonaws.com/6c1f...?X-Amz-Signature=...
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant H as http upload argument
  participant T as Temp provider
  participant S as fsS3 attachments
  participant A as Controller
  C->>H: multipart POST
  H->>T: formidable writes each file to local disk
  H->>H: FileInfoMiddleware, FileValidationMiddleware
  H->>S: copy under BaseName, delete temp copy
  H->>A: IUploadedFile list
  A->>A: TicketAttachment rows
  C->>A: GET attachment
  A->>S: signedUrl(FileKey, until)
  S-->>C: 302 to the bucket
```

- The upload argument parses the form once, writes each file to the local upload provider (`__file_upload_default_provider__`), runs the upload middlewares in order (the global `http.upload.middlewares`, then the route's), and copies the file to the provider named in `fs`. Any failure deletes the temporary files. See [Accept and store file uploads](../http/recipes/04-accept-file-uploads.md).
- `FileValidationMiddleware` decides on the content `FileInfoMiddleware` detected, not on the name or the `Content-Type` the client sent.
- `@FileSystem('attachments')` injects the provider by name. `fsS3` implements the same `fs` API as local disk, so `signedUrl()`, `read()` and `write()` work on both; the dev config swaps the provider without a code change. See [S3 file provider](../fs-s3/01-s3-file-provider.md).
- `signedUrl()` checks the object exists, then asks the configured signer. `S3UrlSigner` presigns a `GetObject`; the link works without credentials until `until`. See [Signed URLs](../fs-s3/04-signed-urls.md).

## Variations

- **CloudFront links.** `signer: { service: 'CloudFrontUrlSigner', domain, publicKeyId, privateKey }` signs links of a distribution in front of the bucket.
- **Cap every link.** A `FsMiddleware` can shorten any `until` a caller asks for; see [Share a file with a time-limited link](../fs/recipes/07-signed-links.md).
- **Large files and bad networks.** [`@spinajs/upload`](../upload/README.md) takes files as numbered, hashed parts that a client can resume after a drop; see [Accept large files with resumable uploads](../upload/recipes/01-resumable-uploads.md).
- **Copy to S3 after the response.** `HttpLazyFileUploader` of [`@spinajs/http-lazy-file-uploader`](../http-lazy-file-uploader/README.md) moves the files in a background job.
- **A bucket per tenant.** See [Store each tenant's files apart](../tenancy/recipes/07-store-each-tenants-files-apart.md).
- **Process the file.** A queue job can `download()` the object to a local temp file, render a thumbnail and `write()` the result back; see [Run background jobs and scheduled work reliably](04-run-background-jobs-and-schedules.md).

## Pitfalls

- **Never build a path from the client's file name.** `Name` and `Type` come from the client. Store under `BaseName` and keep `Name` for display only.
- **Set `maxFileSize` on every upload route.** The formidable default is 200 MB.
- **`fsNative` has no signed links.** `signedUrl()` on a local provider throws `MethodNotImplemented`. For development, serve local files through a route with `FileResponse`, or point the dev provider at a local S3 such as LocalStack.
- **The upload provider must be local.** `__file_upload_default_provider__` is where formidable writes first; it must stay an `fsNative` provider with a `basePath`.
- **A signed link is a bearer credential.** Anyone who has it can download until it expires. Keep `until` short and do not log full links.

## See also

- [fs recipes](../fs/recipes/README.md)
- [`@spinajs/fs-s3`](../fs-s3/README.md)
- [upload recipes](../upload/recipes/README.md)
- [Serve files and generated downloads](../http/recipes/05-serve-files-and-downloads.md)
