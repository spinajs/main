---
area: http
paths:
  - 'packages/http/src/response-methods/file.ts'
  - 'packages/http/src/response-methods/send-file.ts'
  - 'packages/http/src/response-methods/buffer.ts'
  - 'packages/http/src/response-methods/json.ts'
  - 'packages/http/src/response-methods/notModified.ts'
  - 'packages/http/src/response-methods/paged.ts'
  - 'packages/http/src/response-methods/export.ts'
  - 'packages/http/src/middlewares/Paged.ts'
  - 'packages/http/src/route-args/ExportRequest.ts'
  - 'packages/http/src/pagination.ts'
  - 'packages/http/src/list-headers.ts'
  - '**/config/fs*'
imports:
  - '@spinajs/http'
  - '@spinajs/orm-http'
  - '@spinajs/templates'
  - '@spinajs/templates-csv'
  - '@spinajs/templates-xlsx'
symbols:
  - FileResponse
  - ZipResponse
  - BufferResponse
  - JsonFileResponse
  - NotModified
  - etagMatches
  - signedUrl
  - sendFile
  - createReadStream
  - readStream
  - 'extends Response'
  - 'Content-Disposition'
  - 'Accept-Ranges'
  - 'If-Range'
  - 'headers.range'
  - PARTIAL_CONTENT
  - 'text/csv'
  - Query
  - QueryField
  - PagedOk
  - CursorOk
  - Paged
  - Page
  - CursorPage
  - PageQuery
  - CursorQuery
  - PaginationDTO
  - KeysetQuery
  - listReply
  - readList
  - streamList
  - selectCount
  - pageSize
  - perPage
  - 'X-Total-Count'
  - 'Content-Range'
  - ExportResponse
  - ExportRequest
  - mapRows
  - TabularRenderer
---

# HTTP reviewer: downloads and lists

You check files that go out, lists with their pages, and exports of a list. Other replies, cookies and event streams belong to
`responses.md`, files that come in to `uploads.md`, `CacheControl` and hooks to `middlewares.md`, the API document to
`api-docs.md`. Filters and sorting of a model list are the ORM area, and the reply cache `@ResponseCache` is another one.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md` and the skill `.claude/skills/using-http/SKILL.md`
- files: "File responses" and "ETag and 304" in `docs/http/10-responses.md`, `docs/http/recipes/05-serve-files-and-downloads.md`;
  files on S3: `docs/recipes/05-store-uploads-in-s3.md`
- lists: "List replies" and "Paginated replies" in `docs/http/10-responses.md`, "`@Paged`" in
  `docs/http/33-built-in-route-middlewares.md`; lists of a model: `docs/orm-http/12-lists-and-includes.md`
- exports: "Exports through `Accept`" in `docs/http/10-responses.md`, `docs/orm-http/14-exports.md`,
  `docs/templates/10-tabular-renderers.md`

## Files and downloads

### HTTP-FILE-01 (fix): the mechanism fits the size and the place of the file

**Why:** a wrong choice holds the whole file in memory, or copies a remote object for each request.
**Choices:**

| Mechanism | Fits | Does not fit |
| --- | --- | --- |
| `FileResponse({ provider, path, filename })` | a stored file on a local provider; parts, `ETag` and 304 work | S3 or FTP: a temporary copy per request, no 304 |
| `Redirect(await provider.signedUrl(key, { until }))` | files on S3; large files, parts | a provider without signed links: `fsNative` throws `MethodNotImplemented` |
| `ExportResponse` | the same rows as a list route, in a file, without holding them in memory | one document with its own layout |
| `BufferResponse(bytes, mimeType)` | small bytes that are in memory already | a stored or large file |
| `JsonFileResponse(data, filename)` | a small JSON download | many rows: everything is built in memory |
| `ZipResponse({ provider, path })` | one file, or the content of one folder, as a zip attachment | inline display, `headers` of the file, files from several places, parts |
| render, then `FileResponse` with `deleteAfterDownload` | a PDF or report made for this request | a slow report: use a job and give the finished file later |
| own `Response` with `execute()` | a small text or format that is built for the request and is not a list | a stored file; the rows of a list route |

A client that asks for parts of the file (video, PDF viewer, resumed download) is HTTP-FILE-06.

**Find:** look where the bytes come from, how large they get with real data, and which `service` the provider has in the config.
**Break:**
- a whole file is read into memory (`read()`, `Buffer.concat`) to send it;
- `FileResponse` from a remote provider on a route that is called often;
- rows of a list route are turned into a file by hand instead of `ExportResponse`;
- `Content-Disposition` or the encoding of the file name is written by hand for a file that one of the classes can send;
- a render of many seconds inside the request, while the project has a queue.
**Lint covers:** `no-node-fs` reports direct file access, `no-unhandled-pipe` a bare `.pipe()`.
**Source:** `docs/http/10-responses.md`, "Response classes", "File responses" and "`Response`: custom implementation";
`docs/recipes/05-store-uploads-in-s3.md`, "How it works".

### HTTP-FILE-02 (block): the file is tied to the record and the caller, also behind a signed link

**Why:** a provider refuses a path that leaves its root, but not the file of another customer inside it. Who has a signed link has
the file, without a session, until the link expires.
**Find:** follow the path or key of the file back to the request. Look for the step that connects it with the record and the
caller. For `signedUrl()` also read `until` and see where the result goes.
**Break:**
- a key or name from the request goes to `FileResponse` or `signedUrl()` with only a format check;
- the parent record is checked (`/tickets/:id`), but not that the file belongs to this parent;
- the check uses one value and the file is opened with another;
- a signed link lives for hours or days for one click, or it lands in a log line, an audit entry or a stored row.
**Not a break:** the key comes from a row found with the id of the file **and** of its parent.
`@Access('fs:read', { resource: fromFsPath(...) })` checks the same path. A public provider that holds nothing else.
**Source:** `docs/http/recipes/04-accept-file-uploads.md`, "Pitfalls"; `docs/authz-fs/06-uploads-and-routes.md`, "`fromFsPath`";
`docs/recipes/05-store-uploads-in-s3.md`, "Pitfalls".

    // bad: key is a route parameter, so it opens any file of any ticket
    return new FileResponse({ provider: 'tickets', path: key });

    // good: the service finds the row by both ids, or throws
    const file = await this.Attachments.ofTicket(ticket, fileId);
    return new FileResponse({ provider: 'tickets', path: file.Key, filename: file.Name });

### HTTP-FILE-03 (fix): options of a file answer are put where they work

**Why:** a wrong place caches an error for a year, or removes a file that somebody still needs.
**Find:** read the two arguments of `FileResponse`. For `deleteAfterDownload` ask who else reads this path.
**Break:**
- `Cache-Control` or another header of the file is in `IResponseOptions.Headers` (second argument): a 416 or 500 gets it too. It
  goes in `headers` of the first argument;
- `deleteAfterDownload: true` for a stored file that is needed again;
- a file that is made for one request is written to a fixed path, so two requests write the same file. Take a name from `tmpname()`;
- a generated file stays behind after the answer, or when rendering fails.
**Source:** `docs/http/10-responses.md`, "File responses" and "Patterns and antipatterns"; `docs/fs/02-file-operations.md`,
"Instance API".

### HTTP-FILE-04 (block): content of users is not run by the browser or the spreadsheet

**Why:** an HTML or SVG file shown inline runs script on the origin of the application. A CSV cell that starts with `=` runs as a
formula on the computer of the person who opens it.
**Find:** for `disposition: 'inline'` ask who made the file. For CSV built outside `ExportResponse` ask who typed the text.
**Break:**
- an uploaded file goes out `inline` without a strict `Content-Security-Policy` in `headers`, and its type is not limited to
  harmless ones by content;
- a CSV line is joined by hand, or rendered with `Csv` while `templates.csv.escapeFormulas` is off (the default), with text from
  users.
**Not a break:** `attachment`, the default. `ExportResponse` and `CsvTabularRenderer` escape cells themselves. A CSV file that only
programs read.
**Source:** `docs/http/10-responses.md`, "Serve viewer tiles inline"; `docs/templates-csv/04-tabular-export.md`, "Cells";
`docs/templates-csv/02-csv-format-options.md`, "Formula escaping".

### HTTP-FILE-05 (fix): an own validator answers 304 before the work, with the helpers

**Why:** a validator compared by hand misses lists and weak tags, and one that runs after the query saves nothing.
**Find:** `if-none-match`, `ETag` and `NotModified` in the diff.
**Break:** the header compared with `===` instead of `etagMatches()`; the tag is not set on the 200; the tag does not change with
everything that changes the body, such as the caller or the language.
**Not a break:** plain `Ok` replies: Express adds an `ETag` after `http.etag`.
**Source:** `docs/http/10-responses.md`, "ETag and 304".

### HTTP-FILE-06 (block): a file that clients read in parts is served in parts

**Why:** a video player, a PDF viewer and a resumed download send `Range` and make one request for each part. A class without
parts sends the whole file each time, and a file that is removed or changed between two requests breaks the viewer.
**Choices:**

| Mechanism | Answer to `Range` |
| --- | --- |
| `FileResponse` from a local provider | 206 with the part, 416 with the size when nothing of it can be used, 200 with the whole file for several separate parts. `If-Range` and `HEAD` work |
| `FileResponse` from S3, FTP or OneDrive | 206, but each request copies the whole object first. The `ETag` changes each time, so `If-Range` and 304 never match |
| `Redirect` to a signed link | the storage answers. The link must live as long as the client asks for parts |
| `BufferResponse`, `JsonFileResponse`, `ExportResponse` | none: always the whole body |
| `ZipResponse` | a part of a new archive for each request, and 500 where 412 or 416 is due |

**Find:** take each route for a video, audio, PDF or tile, with `disposition: 'inline'`, or whose PR text speaks of seeking or
resuming. Name its class and provider. Then ask what the second and third request for the same file do.
**Break:**
- such a route uses a mechanism that does not serve parts, or `FileResponse` from a remote provider;
- the action reads `Range` itself, or sends 206, 416, `Accept-Ranges` or `Content-Range: bytes ...` by hand;
- `deleteAfterDownload: true`: the file is gone after the first answer, also after a 206, a 304 or a `HEAD`;
- the file is rendered again for each request, or written again under the same path while clients read it. The `ETag` is made of
  size and time, so a resumed download starts from zero, and a client without `If-Range` joins parts of two versions. Keep the
  finished file, and give a new version a new path;
- SVG, JSON or text in parts without `no-transform` in the `Cache-Control` of `headers`, and without `@NoCompression()`: a part of
  1 KiB or more is sent compressed, and no viewer can use it;
- one download is counted, billed or audited in the action or in a hook without a look at the request: it runs for each part. The
  same for a `@RateLimit` with the number of whole downloads on a route of tiles or of a viewer.
**Not a break:** the access check, which must run for each part. 200 with the whole file for a client that asked for several
parts. A small file that is only downloaded as a whole.
**Source:** `docs/http/10-responses.md`, "File responses" and "Important behaviour";
`docs/http/recipes/05-serve-files-and-downloads.md`, "Pitfalls"; `packages/http/src/response-methods/file.ts` and `buffer.ts`.

    // bad: the viewer asks for a second part, and the file is gone
    return new FileResponse({ provider: 'reports', path, disposition: 'inline', deleteAfterDownload: true });

    // good: the finished file stays, and a part carries the bytes on disk
    return new FileResponse({ provider: 'reports', path, disposition: 'inline',
      headers: { 'Cache-Control': 'private, no-transform' } });

## Lists

### HTTP-PAGING-01 (fix): a new list route answers with the list classes

**Why:** the client, the API document and CORS know these headers. A format of its own needs its own code everywhere.
**Choices:**

| Mechanism | Fits | Does not fit |
| --- | --- | --- |
| `listReply(Model, request, options?)` of `@spinajs/orm-http` | a list of a model with filter, sort and paging from the request | data that is not a model query |
| `PagedOk(rows, page, options?)` with `@Paged()` | pages by number or offset, a total that is cheap to count | a large, growing table read to the end |
| `CursorOk(rows, cursor, options?)` with `@Paged({ by: 'cursor' })` | endless scrolling, sync of a growing table | a user interface with page numbers |
| `Ok([...])` | a short list with a natural limit, such as the roles of a user | a table that grows |
| `Page<T>`, `CursorPage<T>` bodies | existing routes only | new routes |

**Find:** look at the return of each action that sends an array or `{ items, total }`.
**Break:**
- a new route sends `{ items, total }`, or writes `X-Total-Count`, `Content-Range` or `Link` by hand;
- a list of a growing table with no paging at all. A table grows when users, jobs or an import of the application add rows;
- an existing route changes from a body with `items` to the list classes, and the PR text does not say that clients break;
- `@Paged()` on the controller instead of the method, or missing beside `PagedOk` and `CursorOk`.
**Source:** `docs/http/10-responses.md`, "List replies" and "Paginated replies"; `docs/orm-http/12-lists-and-includes.md`,
"listReply".

### HTTP-PAGING-02 (block): the page data is true and fits the query parameters of the route

**Why:** a client that follows a wrong link skips rows, repeats a page for ever, or never learns that it is done. A page size
without a maximum is HTTP-ARG-03 in `arguments.md`.
**Find:** compare three places: the query parameters that the action reads, the page info it returns, and the `links` helper.
**Break:**
- `total` is the length of the page, not the number of rows before paging, or is counted without the filters of the list;
- `limit` or `offset` is the value that was asked for, not the one applied;
- `next` is never `null`, or `param` is not the name of the query parameter that the route reads (default `after`);
- the helper does not fit: `offsetLinks()` reads `offset` and `limit`, `pageIndexLinks()` `page` and `pageSize`, `jsonPageLinks()`
  the JSON parameter `pagination`;
- rows are read without a stable order, so two pages overlap;
- a filter whose name holds `token`, `secret`, `password`, `signature`, `apikey` or `api_key`, such as `tokenId`: links leave it
  out, so the next page is not filtered. A token in the path: links repeat it;
- `links` on a route whose query can be long, such as a JSON filter, with a change that removes the limit on the size of `Link`. The
  header repeats the query up to four times, and a proxy answers 502 for headers over a few kilobytes;
- a `Vary` or `Link` in the options of `PagedOk` or `CursorOk`: the reply replaces both. Use `CacheControl` or `appendVary()`.
**Not a break:** `listReply()`: it writes the page data itself, and cuts the limit to 500 or to its `maxLimit`.
**Source:** `docs/http/10-responses.md`, "List replies"; `docs/orm-http/12-lists-and-includes.md`, "listReply".

    // bad: the route reads page and pageSize, total is the length of one page
    return new PagedOk(rows, { total: rows.length, offset, limit, links: offsetLinks() });

    // good
    return new PagedOk(rows, { total, offset: page * pageSize - pageSize, limit: pageSize, links: pageIndexLinks() });

## Exports

### HTTP-EXPORT-01 (block): an export has the same rows, the same checks and a limit

**Why:** an export by another query is the usual way around a filter. Without the limit one click reads the table.
**Find:** put the JSON branch and the export branch of the route next to each other. Compare filters, tenant, access, columns.
**Break:**
- the export uses its own query or route, and a filter or an `@Access` of the list is missing there;
- an export by hand, such as a CSV file that a route writes, has no limit on its rows;
- `exported.maxRows` is not compared with the number of rows before `ExportResponse` is returned (the class does not count), or
  too many rows cut the file without a word instead of a 400;
- own columns hold a `@Hidden()` field, or a `value` function that fails when the field filter took the field away.
**Not a break:** `listReply()` and `streamList()` with `{ maxRows }` count themselves. `exportColumnsOf()` leaves hidden columns
out.
**Source:** `docs/http/10-responses.md`, "Exports through `Accept`"; `docs/orm-http/14-exports.md`, "More rows than the cap".

    // bad: no limit
    if (exported) return new ExportResponse(this.Orders.stream(filter), COLUMNS, exported, 'orders');

    // good
    if (exported) {
      if ((await this.Orders.count(filter)) > exported.maxRows) throw new BadRequest('too many rows, use a filter');
      return new ExportResponse(this.Orders.stream(filter), COLUMNS, exported, 'orders');
    }

### HTTP-EXPORT-02 (block): the rows of an export can be read after the handler returned

**Why:** the rows are pulled while the file is sent. A closed transaction, a lost tenant or an open cursor breaks the file when
the status 200 is sent already.
**Find:** follow the iterable to its query, and look what surrounds the place where it is built.
**Break:**
- the handler opened a transaction for it, which has ended when the rows are read;
- the route works inside `runAs()` or `runInTenant()`, but the `ExportResponse` is built outside that block: it reads with the
  rights of the place where it was built;
- a generator holds a connection or lock between rows, or opens something and has no `finally`;
- all rows are loaded first and then wrapped in an iterable;
- the route also has `@ResponseCache`.
**Source:** `docs/http/10-responses.md`, "Exports through `Accept`"; `docs/templates/10-tabular-renderers.md`, "Important
behaviour".

### HTTP-EXPORT-03 (fix): the renderer is registered, and a new one escapes its format

**Why:** without a renderer `@ExportRequest()` gives `undefined`. A client that accepts only CSV then gets 406, and one that accepts
JSON too gets JSON in place of its file.
**Find:** the import of `@spinajs/templates-csv` or `@spinajs/templates-xlsx`, every `extends TabularRenderer`, and each `onAfter`
that changes `ctx.response.data` and can meet a route with `ExportResponse`.
**Break:**
- the package is imported with `import type` only, or after the first request: the list of renderers is built once;
- a renderer without `@Injectable(TabularRenderer)`;
- a renderer that writes cells as they are, or that collects all rows before it writes;
- a middleware that hides or changes fields only through `ctx.response.data`: that is `null` for an export, so the file shows
  them all. It needs `mapRows()` when the reply is an `ExportResponse`.
**Source:** `docs/templates/10-tabular-renderers.md`, "Contract" and "Important behaviour"; `docs/http/10-responses.md`, "Exports
through `Accept`".

## Changes inside the package

These rules are for a pull request that changes `packages/http/src`. HTTP-RESPONSE-20 and HTTP-RESPONSE-21 in `responses.md` hold
for these files too.

### HTTP-FILE-20 (block): each way a file answer can end leaves the right status, headers and disk

**Why:** every download of every application goes through `FileResponse` and `sendFileAt()`. A wrong header on an error is cached,
and a copy that is not removed fills the disk.
**Find:** in a change of `response-methods/file.ts` or `send-file.ts` follow these requests: a whole file, one part, a part past the
end, a matching and an old `If-Range`, 304, 412, `HEAD`, a file that is gone, a read error before and in the body, and a client
that leaves. Compare with the table in "File responses". The cases are in `test/file-response-send.test.ts` and
`test/inline-file-response.test.ts`.
**Break:**
- a file is sent with `res.sendFile(path)` in place of `sendFileAt()`: a provider below a folder such as `.config` then answers
  404 or 500;
- 416 without `Content-Range: bytes */<size>`, or a body on 304, 412, 416 or `HEAD`;
- headers of the file are set before `send` has found it, so they stay on a 404 or 500;
- after a failure before the body the headers are not as they were before the file: a file header stays, or a value of a middleware
  that a file header replaced does not come back;
- `req.headers.range` is rewritten and not put back, or is rewritten for more spellings than the page lists;
- the temporary copy of a remote provider stays after a failure or when the client leaves, or the own file of a local or wrapping
  provider is removed as if it were a copy;
- a failure after the headers ends the reply in place of `res.destroy()`, or a client that left (`ECONNABORTED`) fails the action
  or writes a warning;
- the fields of a file system error (`path`, `syscall`, `errno`) get into the body. It is the `inner` of an `IOFail`.
**Not a break:** `ZipResponse` hands a failure of `send` to the error handler as it is: documented.
**Source:** `docs/http/10-responses.md`, "File responses" and "Important behaviour"; `packages/http/CLAUDE.md`, "Invariants"; the
comments in `packages/http/src/response-methods/file.ts` and `send-file.ts`.

### HTTP-PAGING-20 (fix): a new list header is known to CORS and to the API document

**Why:** a page on another origin cannot read a header that CORS does not expose, and the client does not know that it exists.
**Find:** search the name of each header that `PagedOk`, `CursorOk` or `ExportResponse` sends in the two files below.
**Break:** the header is missing in `LIST_RESPONSE_HEADERS` of `packages/http/src/list-headers.ts`; a class sends it and
`PagedMiddleware` does not document it; or `PagedMiddleware` documents it and `packages/openapi/src/list-headers.ts` does not
repeat it.
**Not a break:** the second file follows in a pull request that the PR text names.
**Source:** `docs/http/16-cors.md`, "Configuration"; `docs/http/33-built-in-route-middlewares.md`, "`@Paged`".

## Features without a rule

- `http.etag` and `http.export.maxRows`: settings of the application.
- The weak `ETag` and the encoding of `filename`: the classes do this alone; a hand-made copy is HTTP-FILE-01.
- `PageQuery` and `CursorQuery`: types of the query for the compiler; the limit of the size is HTTP-ARG-03 in `arguments.md`.
- `types` of `@ExportRequest()`: which formats a route offers is a choice of the application.
