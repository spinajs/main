# Accept and store file uploads

Take files from a multipart form, refuse the ones that are too big or of the wrong kind by their content, and land the rest in the storage they belong to, all declared in the options of one parameter decorator. The action receives the stored files and the text fields of the same form.

## When to use

- Users attach documents or images to a record (a support ticket, a contract, a profile).
- You import data from an uploaded CSV or JSON file.

## What you need

- Packages: `@spinajs/http`, `@spinajs/fs`
- A file provider for the stored files in `fs.providers` ([Providers and configuration](../../fs/01-providers-and-configuration.md)).
- The upload directory provider `__file_upload_default_provider__`; `@spinajs/http` ships it as `fsNative` in `os.tmpdir()`.
- For checks by content, `FileInfoService` of `@spinajs/fs`, which runs `exiftool` ([File metadata](../../fs/10-file-metadata.md)).

## Steps

1. Add the target provider and a size cap that applies to every upload, in a config file of the app:

```ts title="src/config/uploads.ts"
import { join } from 'node:path';

export default {
  fs: {
    providers: [{ service: 'fsNative', name: 'ticket-files', basePath: join(process.cwd(), 'data', 'tickets') }],
  },
  http: {
    upload: {
      // Every @File()/@Files(): content-based file info, refused above 25 MB.
      middlewares: ['FileInfoMiddleware', { service: 'FileValidationMiddleware', options: { size: { max: 25 * 1024 * 1024 } } }],
    },
  },
};
```

2. Declare the upload route. `@Files()` gives every file of the form field named like the parameter; `@FormField()` reads one text field of the same form. The options validate each file by its content, then copy it to `ticket-files`.

```ts sample
import { BaseController, BasePath, FileResponse, Files, FileTypeEnum, FileValidationMiddleware, FormField, Get, IUploadedFile, Ok, Param, Post } from '@spinajs/http';

@BasePath('tickets')
export class TicketAttachmentsController extends BaseController {
  /** POST /tickets/7/attachments  multipart: "description" = text, "attachments" = PDF or image files, 10 MB together */
  @Post(':id/attachments')
  public attach(
    @Param() id: number,
    @Files({
      required: true,
      maxFileSize: 10 * 1024 * 1024,
      fileInfo: true,
      fs: 'ticket-files',
      middlewares: [{ service: FileValidationMiddleware, options: { types: [FileTypeEnum.pdf, FileTypeEnum.png, FileTypeEnum.jpg] } }],
    })
    attachments: IUploadedFile[],
    @FormField() description: string,
  ) {
    return new Ok({
      ticket: id,
      description,
      files: attachments.map((file) => ({ id: file.BaseName, name: file.Name, bytes: file.Size, type: file.Info?.MimeType })),
    });
  }

  /** GET /tickets/7/attachments/<id from the upload answer> */
  @Get(':id/attachments/:file')
  public download(@Param() _id: number, @Param() file: string) {
    return new FileResponse({ provider: 'ticket-files', path: file });
  }
}
```

3. Try it:

```sh
curl -F description='Lamp arrived broken' -F attachments=@photo.jpg -F attachments=@invoice.pdf \
  localhost:3000/tickets/7/attachments
# 200 {"ticket":7,"description":"Lamp arrived broken","files":[{"id":"6c1f...","name":"photo.jpg","bytes":48211,"type":"image/jpeg"}, ...]}
curl -F description='x' -F attachments=@setup.exe localhost:3000/tickets/7/attachments
# 400: the content is not one of the allowed types
```

## How it works

1. The file argument runs before every other argument, so the multipart body is parsed once. formidable writes each file to the `__file_upload_default_provider__` directory; files that take more than `maxFileSize` together answer 413.
2. The upload middlewares run on each file in order: first those in `http.upload.middlewares`, then the route's own. `FileInfoMiddleware` fills `Info` (MIME type detected from the content, image size, ...) because the route sets `fileInfo: true`; `FileValidationMiddleware` throws `ValidationFailed` (400) for a file that breaks a rule.
3. With `fs` naming another provider, each file is copied there under its `BaseName` and the temporary copy is deleted. `file.Provider` is then that provider.
4. A failure in steps 2 and 3 deletes the temporary files of this argument. The action receives `IUploadedFile` objects, an array for `@Files()` or an array-typed `@File()`.

Details and every option: [File uploads](../08-file-uploads.md) and [Upload middlewares and uploaders](../09-upload-middlewares-and-uploaders.md).

## Variations

- **One file.** `@File(options) contract: IUploadedFile` gives the first file of the field.
- **Images with rules.** `FileValidationMiddleware` also checks `proportions` (`FileProportions['16:9']`) and `resolution` (`{ minWidth: 1280 }`); see [the cover image example](../09-upload-middlewares-and-uploaders.md#accept-169-cover-images-between-1280-and-3840-pixels-wide).
- **Import a CSV.** `@CsvFile(options) @Type(Array.ofType(ContactRow)) rows: ContactRow[]` parses the file with `csv-parse`, validates each row against a schema and builds `ContactRow` instances; `@JsonFile()` parses a JSON file ([Import contacts](../08-file-uploads.md#import-contacts-from-a-csv-file)).
- **All text fields at once.** `@Form() ticket: TicketForm` collects every text field into one object, `address[city]` into `{ address: { city } }`.
- **Your own processing step.** Extend `FileUploadMiddleware` (rename, scan, convert) and list it in `middlewares` ([custom middleware](../09-upload-middlewares-and-uploaders.md#fileuploadmiddleware-custom-implementation)).
- **Slow remote storage.** An uploader moves the files after the middlewares: write a `FormFileUploader`, or use `HttpLazyFileUploader` of [`@spinajs/http-lazy-file-uploader`](../../http-lazy-file-uploader/README.md) to copy in a background job.
- **Archives.** `ZipFileTransformer` zips each file in place; `UnzipFileTransformer` unpacks an uploaded archive.

## Pitfalls

- The download route of this sample does not check that the file belongs to the ticket: any ticket number with a known file id returns it. Store the ids of the upload answer with the ticket and look the file up there first, above all when access depends on the ticket.
- `Name` and `Type` come from the client. Never build a path from `Name` and never trust `Type`; check the content with `FileValidationMiddleware` and read `Info.MimeType`.
- Set `maxFileSize` on every upload route: the formidable default is 200 MB. It limits all files of the request together, not each file.
- Without `fs` or an uploader, the files stay in the temporary directory after a successful request. So do files in form fields the route does not declare. Move what you keep, and clean the directory regularly.
- `__file_upload_default_provider__` must be an `fsNative` provider with a `basePath`: formidable writes to local disk before anything else runs.
- `@FormField()` answers 400 when the field is missing. Read optional fields with `@Form()`.
- A `FileUploadMiddleware` that takes options must be `@NewInstance()`, or every route gets the options of the first one resolved.

## See also

- [File uploads](../08-file-uploads.md)
- [Upload middlewares and uploaders](../09-upload-middlewares-and-uploaders.md)
- [Serve files and generated downloads](05-serve-files-and-downloads.md)
- [`@spinajs/fs`](../../fs/README.md)
