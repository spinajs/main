# Serve files and generated downloads

Send a stored file as a download or show it in the browser, with byte ranges, `ETag` and 304 handled for you, and stream a file you generate on the fly through a response class of your own.

## When to use

- Users download invoices, reports or attachments kept in a file provider.
- A browser plays a video or opens a PDF and needs range requests to seek.
- An export (CSV, a custom format) is built per request and never stored.

## What you need

- Packages: `@spinajs/http`, `@spinajs/fs`
- A file provider holding the files, in `fs.providers` ([Providers and configuration](../../fs/01-providers-and-configuration.md)). Range requests and 304 work best from a local (`fsNative`) provider.

## Steps

1. Add the provider in a config file of the app:

```ts title="src/config/files.ts"
import { join } from 'node:path';

export default {
  fs: {
    providers: [
      { service: 'fsNative', name: 'invoices', basePath: join(process.cwd(), 'data', 'invoices') },
      { service: 'fsNative', name: 'videos', basePath: join(process.cwd(), 'data', 'videos') },
    ],
  },
};
```

2. Return a `FileResponse`. `disposition` decides between a download (`attachment`, the default) and showing it in the browser (`inline`); `headers` are sent with the file answers only, never with an error.

```ts sample
import { BaseController, BasePath, FileResponse, Get, Param } from '@spinajs/http';

@BasePath('files')
export class FilesController extends BaseController {
  /** GET /files/invoices/2026-0042 → attachment "invoice-2026-0042.pdf" */
  @Get('invoices/:number', { number: { type: 'string', pattern: '^\\d{4}-\\d{4}$' } })
  public invoice(@Param() number: string) {
    return new FileResponse({
      provider: 'invoices',
      path: `${number}.pdf`,
      filename: `invoice-${number}.pdf`,
      mimeType: 'application/pdf',
    });
  }

  /** GET /files/videos/onboarding.mp4, played and seeked in the browser */
  @Get('videos/:name', { name: { type: 'string', pattern: '^[a-z0-9-]+\\.mp4$' } })
  public video(@Param() name: string) {
    return new FileResponse({
      provider: 'videos',
      path: name,
      disposition: 'inline',
      // no-transform keeps the compression middleware off, so a 206 carries the bytes on disk.
      headers: { 'Cache-Control': 'private, max-age=3600, no-transform' },
    });
  }
}
```

3. For content built per request, extend `Response` and override `execute()`. `prepareResponse()` awaits the data, so the action may pass a promise.

```ts sample
import { BaseController, BasePath, Get, Query, Response } from '@spinajs/http';
import * as express from 'express';

type Row = Record<string, string | number | null>;

export class CsvResponse extends Response<Row[] | Promise<Row[]>> {
  constructor(
    rows: Row[] | Promise<Row[]>,
    protected Filename: string,
  ) {
    super(rows);
  }

  public async execute(_req: express.Request, res: express.Response): Promise<void> {
    const rows = (await this.prepareResponse()) as Row[];
    const columns = rows.length ? Object.keys(rows[0]) : [];
    const cell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

    res.status(200);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(this.Filename)}`);
    res.send([columns.join(','), ...rows.map((row) => columns.map((c) => cell(row[c])).join(','))].join('\n'));
  }
}

async function salesOf(month: string): Promise<Row[]> {
  return [{ month, sku: 'LMP-1', units: 12, revenue: 588 }];
}

@BasePath('reports')
export class SalesExportController extends BaseController {
  /** GET /reports/sales.csv?month=2026-11 */
  @Get('sales.csv', { month: { type: 'string', pattern: '^\\d{4}-\\d{2}$' } })
  public sales(@Query(null, { required: true }) month: string) {
    return new CsvResponse(salesOf(month), `sales-${month}.csv`);
  }
}
```

4. Try it:

```sh
curl -OJ localhost:3000/files/invoices/2026-0042                 # 200, saved as invoice-2026-0042.pdf
curl -i -r 0-1023 localhost:3000/files/videos/onboarding.mp4      # 206, Content-Range: bytes 0-1023/<size>
curl -i -H 'If-None-Match: W/"<etag from the last answer>"' localhost:3000/files/videos/onboarding.mp4   # 304
curl -i localhost:3000/files/invoices/2026-9999                  # 404 when the file does not exist
curl 'localhost:3000/reports/sales.csv?month=2026-11'
```

## How it works

1. `FileResponse` looks up the provider (a missing one answers 500) and checks that the file exists (else 404).
2. It gets a local path from the provider, a temporary copy for a remote one, and sends it with Express' `res.sendFile`.
3. `send` adds `Accept-Ranges`, a weak `ETag` from size and modification time, and `Last-Modified`, and answers `Range`, `If-Range`, `If-None-Match`, `If-Modified-Since` and `HEAD` requests: 206, 304, 412 or 416 as the request asks.
4. A response with its own `execute()` writes the answer itself. It still goes through the route middlewares' `onAfter`, and a thrown error goes to the error handler.

The full table of requests and answers: [File responses](../10-responses.md#file-responses).

## Variations

- **Delete after sending.** `deleteAfterDownload: true` removes a generated file once it was sent (after any answer, a 206 or 304 too).
- **Zip on the fly.** `new ZipResponse({ provider: 'invoices', path: '2026-0042.pdf' })` zips the file and sends `2026-0042.pdf.zip` as an attachment; the archive is deleted afterwards.
- **Data as a JSON download.** `new JsonFileResponse(data, 'export.json')` sends `data` as a JSON attachment, whole and from memory. Write a large export to a provider and send it with `FileResponse` instead.
- **A page.** `new TemplateResponse('invoice.pug', model)` renders a template from the `__fs_http_templates__` provider ([Responses](../10-responses.md#response-classes)).
- **Strong or no ETags for JSON.** `http.etag` (`'weak'`, `'strong'`, `false`) decides the `ETag` of replies sent with `res.send`; file answers keep the weak one ([ETag and 304](../10-responses.md#etag-and-304)).
- **Cache rules per route.** `@Middleware(CacheControl, 300, { private: true })` sets `Cache-Control` on successful replies and `no-store` on errors.

## Pitfalls

- Put file headers in the `headers` option, not in `IResponseOptions.Headers`: the second also stays on a 416 or 500, which a cache would then keep as long as the file.
- A remote provider (S3, FTP) downloads a temporary copy on every request; ranges then transfer the whole object first, and 304 never matches. Redirect to a presigned URL instead.
- The compression middleware gzips a 206 of a compressible type, which range clients cannot use. Add `no-transform` to `Cache-Control` for ranged files, or `@NoCompression()` to the route.
- Validate path parameters with a `pattern`, as above, before they become a provider path.
- Return a `Response` and do not write to `res` in the action. A direct write skips the `onAfter` hooks of the route middlewares.

## See also

- [Responses](../10-responses.md)
- [Accept and store file uploads](04-accept-file-uploads.md)
- [`@spinajs/fs`](../../fs/README.md)
