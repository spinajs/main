---
area: http
paths:
  - 'packages/http/src/route-args/FromForm.ts'
  - 'packages/http/src/file-middlewares/**'
  - 'packages/http/src/uploaders/**'
  - 'packages/http-lazy-file-uploader/src/**'
  - '**/config/http*'
  - '**/config/upload*'
  - '**/config/queue*'
imports:
  - '@spinajs/http'
  - '@spinajs/http-lazy-file-uploader'
  - 'formidable'
  - 'multer'
  - 'busboy'
symbols:
  - File
  - Files
  - CsvFile
  - JsonFile
  - Form
  - FormField
  - IUploadedFile
  - IUploadOptions
  - FileUploadMiddleware
  - FormFileUploader
  - HttpLazyFileUploader
  - LazyUploadJob
  - RequestStream
  - formidable
  - multer
  - busboy
  - 'multipart/form-data'
  - base64
---

# HTTP reviewer: uploads

You check files and form fields that come in: the file arguments, upload middlewares, uploaders and the lazy uploader with its
job. Raw bodies (`@RequestStream()`, `@RawBody()`) belong to `raw-input.md`, schemas and DTOs to `validation.md`, files that go
out to `downloads-and-lists.md`. How a job is routed, retried and consumed in general is the queue area; here are only the points
of the copy job.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md` and the skill `.claude/skills/using-http/SKILL.md`
- file arguments: `docs/http/08-file-uploads.md` and `docs/http/recipes/04-accept-file-uploads.md`
- middlewares and uploaders: `docs/http/09-upload-middlewares-and-uploaders.md`
- the lazy uploader: `docs/http-lazy-file-uploader/`, all three pages and both recipes. This package has no `CLAUDE.md`

## Files and form fields

### HTTP-UPLOAD-01 (fix): the way in fits the size of the file and what the action needs

**Why:** a form upload that breaks at 90% starts again from zero, and a copy to slow storage keeps the user waiting.
**Choices:**

| Mechanism | Fits | Does not fit |
| --- | --- | --- |
| `@File({ fs })`, `@Files({ fs })` | files up to some tens of MB from a form; the action needs the file in its storage | slow remote storage with large files |
| `@File({ uploader: { service: HttpLazyFileUploader, options } })` | a plain form, slow or remote storage, an answer before the copy | an action that reads the stored file |
| `@spinajs/upload` | large files, bad networks, resume, quotas per user | a small avatar or attachment |
| `@RequestStream()` | one file as the whole body, sent by another program | a browser form |
| `@CsvFile()`, `@JsonFile()` | the content matters and the file does not; a few thousand rows | a large import: all rows are held in memory |
| `ConfigFileUploads` of `@spinajs/configuration-http` | the value of a configuration entry of type `file` | files of users |

**Find:** read the largest allowed size, the kind of client and the target provider, then see what the action does with the file.
**Break:**
- an own parser (`formidable`, `multer`, `busboy`) beside the arguments of the package;
- a file as base64 text in a JSON body;
- own code for chunks or resume, which `@spinajs/upload` has;
- an import of a large file inside the request, although the project has a queue.
**Source:** `docs/http-lazy-file-uploader/recipes/01-copy-uploads-in-a-background-job.md`, "When to use";
`docs/http/08-file-uploads.md`, "Best practices"; `docs/upload/recipes/01-resumable-uploads.md`, "When to use".

### HTTP-UPLOAD-02 (block): every upload route limits the size and checks the type by content

**Why:** the default limit is 200 MB for each request. The type and the extension that the client sends can be anything.
**Find:** read the options of every `@File()`, `@Files()`, `@CsvFile()` and `@JsonFile()`, then `http.upload.middlewares` in the
config of the application or package.
**Break:**
- no `maxFileSize`. A `size` rule of `FileValidationMiddleware` does not replace it: that rule runs when the whole body is on the
  disk already;
- `maxFileSize` is meant for each file, but several files come: it counts all files of the request together;
- no `FileValidationMiddleware` with `types` on a route that only takes some types, or the middleware without any rules, which
  checks nothing;
- code that reads `file.Info` with neither `fileInfo: true` nor a `types`, `proportions` or `resolution` rule of
  `FileValidationMiddleware`, which fills it too.
**Not a break:** the global list holds the type rule already. A route of a trusted machine client that says so in the PR text needs
no type rule, but it needs a size. `@JsonFile()` without a type rule: other content answers 400. `@CsvFile()` runs no middlewares;
its rows are HTTP-UPLOAD-06.
**Source:** `docs/http/08-file-uploads.md`, "`IUploadOptions`", "Important behaviour" and "Best practices";
`docs/http/recipes/04-accept-file-uploads.md`, "Pitfalls"; `packages/http/src/file-middlewares/validation.ts`.

### HTTP-UPLOAD-03 (block): `Name` and `Type` of the client decide nothing

**Why:** a name such as `../../app.js` or a type `image/png` on a script is easy to send.
**Find:** every use of `file.Name`, `file.Type` and `file.OriginalFile` after the argument.
**Break:**
- `Name` in a path, a storage key, a shell command or a header built by hand;
- `Type`, or the extension of `Name`, in a condition or as the type that the download sends later.
**Not a break:** `Name` is stored and shown as text, or given as `filename` to `FileResponse`.
**Source:** `docs/http/08-file-uploads.md`, "Patterns and antipatterns" and "`IUploadedFile`".

    // bad
    if (file.Type !== 'application/pdf') throw new BadRequest('pdf only');
    await docs.write(`contracts/${file.Name}`, data);

    // good: type by content, key made by the server
    @File({ maxFileSize: 5_000_000, fs: 'contracts', fileInfo: true,
      middlewares: [{ service: FileValidationMiddleware, options: { types: [FileTypeEnum.pdf] } }] }) file: IUploadedFile
    // the key is file.BaseName, the type is file.Info.MimeType

### HTTP-UPLOAD-04 (block): no temporary file stays after the request

**Why:** nobody cleans the upload directory. The disk fills, and the files of users lie there without an owner.
**Find:** for each upload route ask who removes the temporary file when the action **succeeds**. The package removes it only after
an error in a middleware, copy or uploader, and after a copy to `fs`.
**Break:**
- the action reads the file and returns: no `fs`, no uploader, no `rm()`;
- `@CsvFile()` or `@JsonFile()` without `DeleteFile: true`;
- the action throws after it read the file, and the removal is not in a `finally`;
- `@File()` or `@Files()` without `fs` and uploader beside a form field, path or query value with a schema: files are read first, so
  a 400 for the other value comes before the action and its `finally`;
- an own middleware or uploader writes another copy and leaves the first one.
**Not a break:** the application cleans the directory on a schedule, and the PR text names the job.
**Lint covers:** `no-leaked-download` knows `download()` and `resolveLocalPath()`, not uploads.
**Source:** `docs/http/08-file-uploads.md`, "How it works", "Important behaviour" and "Best practices".

### HTTP-UPLOAD-05 (fix): the action handles a missing file and several file fields

**Why:** without `required` a form without the file ends in a 500 on `undefined`. Of several arguments only one sets the limits.
**Find:** read the type and the options of each file argument, then its first use.
**Break:**
- `@File()` without `required: true`, and the action uses the file without a check;
- two file arguments with different `maxFileSize` or other parser options: only one set counts, and nobody can see which;
- the name of the parameter is not the name of the form field: there is no option for another name;
- `@Files()` and a loop that stops at the first file, so the rest stay in the directory.
**Source:** `docs/http/08-file-uploads.md`, "`IUploadOptions`" and "Important behaviour".

### HTTP-UPLOAD-06 (block): parsed content is validated like a body

**Why:** `@JsonFile()` gives the content as it was sent, and `@CsvFile()` skips every upload middleware. A bad row reaches the
database.
**Find:** for `@JsonFile()` look for the first step that checks the value. For `@CsvFile()` look for a schema and for the limits.
**Break:**
- `@JsonFile() data: SomeDto` used as if it were validated. Validate it in the action or service with `DataValidator`;
- `@CsvFile()` without `Schema`, and without `@Type(Array.ofType(Row))` whose `Row` has a `@Schema`;
- `@CsvFile()` without `columns`, and the code reads fields by name: each row is a list of cells, the header line included;
- a type or size rule expected from `http.upload.middlewares` on a `@CsvFile()` route: they do not run there;
- an uploader, or a middleware that renames or zips the file, on `@JsonFile()`: it reads the first path afterwards and fails.
**Source:** `docs/http/08-file-uploads.md`, "`@CsvFile()`" and "Decorators".

    // bad: the type is only a wish
    public import(@JsonFile() rules: PriceRules) { return this.Prices.apply(rules); }

    // good: limited, removed, checked before use
    public async import(@JsonFile({ maxFileSize: 1_000_000, DeleteFile: true }) rules: unknown) {
      return new Ok(await this.Prices.applyChecked(rules)); // validates against PriceRulesSchema first
    }

### HTTP-UPLOAD-07 (block): a stored file belongs to a record, and the caller may write that record

**Why:** a key alone says nothing about the owner. The download route then has nothing to check, and a failed save leaves a file
that nobody can find.
**Find:** look at the policy of the upload route, then at what is saved after the file, then at the path for errors.
**Break:**
- the route checks the login, but not the record in its path;
- the key goes to the client and is not stored with its record and owner;
- the client sends the key back later, and the server links it to a record without a check of who uploaded it;
- the file is in its final storage (`fs` copies it before the action runs), then the action refuses it or saving the row fails, and
  nothing removes the file.
**Not a break:** a clean-up job for files without a row that exists and is named.
**Source:** `docs/http/recipes/04-accept-file-uploads.md`, "Pitfalls"; `docs/recipes/05-store-uploads-in-s3.md`, "Steps".

### HTTP-UPLOAD-08 (fix): text fields use the argument that fits the form

**Why:** a wrong argument answers 400 for an optional field, or finds nothing.
**Choices:** `@FormField(schema?)`: one field that must be there. `@Form()`: several or optional fields, as one DTO. `@Body()`: a
form that is sent urlencoded, without files.
**Find:** compare the content type of the form with the arguments of the action.
**Break:**
- `@FormField()` for an optional field: a missing one answers 400;
- `@Form()` or `@FormField()` on an urlencoded form, or `@Body()` on a multipart one;
- a multipart route with text fields only and no `http.bodyLimits` for its path: files in undeclared fields are still written to
  disk.
**Source:** `docs/http/08-file-uploads.md`, "`@FormField()` and `@Form()`" and "Best practices".

## Upload middlewares and uploaders

### HTTP-UPLOADER-01 (fix): a check or change of a file is made in the right place

**Why:** a check in the action runs after the file was copied to its storage.
**Choices:**

| Place | Fits | Does not fit |
| --- | --- | --- |
| `FileValidationMiddleware` in `middlewares` of the route | size of each file, type, proportions, resolution | the content of rows or JSON |
| the same in `http.upload.middlewares` | a limit for every route of the application | a rule for one route; the config of a shared package |
| own `FileUploadMiddleware` | a check or change of the file itself that no shipped class does; a refusal | a copy to another storage |
| own `FormFileUploader` | another target or layout of the storage | a refusal: see HTTP-UPLOADER-04 |
| the action or service | rules that need the record or other arguments | rules about the file alone |

**Find:** for each new middleware, uploader and check in an action compare its work with the shipped classes.
**Break:** an own class for what `FileValidationRules` can express; size or type checked in the action; an uploader that only
copies to one provider, which `fs` does; a package that changes `http.upload.middlewares` for the whole application.
**Source:** `docs/http/09-upload-middlewares-and-uploaders.md`, "Shipped middlewares" and "Services and extension points".

### HTTP-UPLOADER-02 (block): a middleware or uploader with options is built for each use and found by name

**Why:** a singleton keeps the options of the first route that used it. The second route silently gets the limits of the first.
**Find:** the constructor, the decorators and the name of each class that extends `FileUploadMiddleware` or `FormFileUploader`.
**Break:**
- constructor options and no `@NewInstance()`;
- no `@Injectable()`, although a string or the config names the class;
- registered only in a child container: uploads are resolved from the root one;
- a class name that another class has: the container keeps instances by name;
- data of one request in a field of a class without `@NewInstance()`.
**Source:** `docs/http/09-upload-middlewares-and-uploaders.md`, "Patterns and antipatterns", "Important behaviour" and "How it
works".

    // bad: every route gets the options of the first one
    @Injectable()
    export class WatermarkMiddleware extends FileUploadMiddleware { constructor(private o: IOptions) { super(); } }

    // good
    @Injectable()
    @NewInstance()
    export class WatermarkMiddleware extends FileUploadMiddleware { constructor(private o: IOptions) { super(); } }

### HTTP-UPLOADER-03 (block): checks run before changes, and the global list keeps its default

**Why:** a zip made first hides the type of the file from every later check.
**Find:** write down the real order: `http.upload.middlewares`, then `middlewares` of the route, each over all files, then the
copy to `fs`, then the uploader.
**Break:**
- `ZipFileTransformer`, `UnzipFileTransformer` or another change before `FileValidationMiddleware`;
- `AuthzUploadMiddleware` before a middleware that gives the file another name;
- a config that sets `http.upload.middlewares` without `FileInfoMiddleware`, while a route uses `fileInfo: true`;
- a middleware that uses `file.Provider` as the target: during the middlewares it is the upload directory.
**Source:** `docs/http/09-upload-middlewares-and-uploaders.md`, "Best practices" and "Important behaviour";
`docs/authz-fs/06-uploads-and-routes.md`, "Configuration".

### HTTP-UPLOADER-04 (block): a file is refused in a middleware, with an error that the client understands

**Why:** every error of an uploader becomes one `IOFail`, so the client gets a 500 for its own mistake.
**Find:** each `throw` in a middleware or uploader, and the class of the error.
**Break:**
- an uploader that throws to refuse the file, its type or the caller;
- a middleware that throws `Error` or `IOFail` for bad input. Use `ValidationFailed` or `BadRequest` (400), `Forbidden` (403);
- a middleware that catches an error and returns the file, so the check does nothing;
- a message with a path of the server or the text of a parser.
**Source:** `docs/http/09-upload-middlewares-and-uploaders.md`, "Best practices";
`docs/http-lazy-file-uploader/03-custom-uploaders-and-jobs.md`, "Important behaviour".

### HTTP-UPLOADER-05 (block): the returned file describes what is stored now

**Why:** the action, the copy to `fs` and the next middleware work with these fields. A wrong name copies nothing or the old file.
**Find:** compare the returned object of `beforeUpload()` or `upload()` with what the code did to the file.
**Break:**
- the file was changed or moved, and `BaseName`, `Size` or `Type` is the old one;
- a middleware returns an absolute path as `BaseName`;
- an uploader moved the file to a place that the action cannot read and does not set `Provider: null`;
- the source is not removed after the copy, or it is removed before the copy is complete;
- the action uses `file.Provider` without a check, although its uploader sets `null`;
- `fs` and an uploader with its own target on one route, without a reason: the file is copied twice.
**Not a break:** `fs` beside `HttpLazyFileUploader` for a worker on another host, or for a scanner that reads the source: see
HTTP-LAZY-03.
**Source:** `docs/http/09-upload-middlewares-and-uploaders.md`, "`FormFileUploader`: custom implementation" and "Shipped
middlewares".

### HTTP-UPLOADER-06 (block): an archive of a user is not unpacked without limits

**Why:** some kilobytes of zip can unpack to gigabytes. `unzip()` refuses entries that leave the folder, but it has no limit for
size.
**Find:** `UnzipFileTransformer` and `unzip()` on a file that came with the request.
**Break:**
- a route for ordinary users unpacks, and nothing checks the unpacked size first;
- entries are used without a check of their type: the type rules saw only the archive;
- the action treats `BaseName` as a file: it is a folder then, and somebody has to remove it.
**Not a break:** only administrators or a trusted program can call the route, and the policy shows it.
**Source:** `docs/fs/02-file-operations.md`, "Zip and unzip"; `docs/http/09-upload-middlewares-and-uploaders.md`, "Shipped
middlewares".

## The lazy uploader

### HTTP-LAZY-01 (block): the uploader gets its target on every route

**Why:** without options the request answers 200, and every copy fails later. The user never learns that the file is lost.
**Find:** each `uploader:` with `HttpLazyFileUploader` or a subclass, then the provider name in the config of the web process
**and** of the worker.
**Break:** the bare class or its name as a string; `fs` names a provider that one of the two processes does not have. The request
does not check the name.
**Source:** `docs/http-lazy-file-uploader/01-lazy-file-upload.md`, "Patterns and antipatterns" and "Best practices".

    // bad: passes {}, each job ends with IOFail
    @File({ uploader: HttpLazyFileUploader }) file: IUploadedFile

    // good
    @File({ uploader: { service: HttpLazyFileUploader, options: { fs: 'invoices-s3' } } }) file: IUploadedFile

### HTTP-LAZY-02 (block): the action treats the file as not stored yet

**Why:** the copy runs after the answer. At that moment the target has no file, and `Provider` is `null`.
**Find:** everything that the action does with the file, and what the client or another service is told.
**Break:**
- `file.Provider` is read, or the action opens `BaseName` in the target;
- a signed link, a thumbnail or an event "file is ready" made in the action;
- `Name` is stored instead of `BaseName`, the only key to the copy;
- the action removes the temporary file, which the job still needs;
- code or a text says that the file is lost because its key is missing in the target. The copy can still wait: the row of the job
  tells the two apart.
**Source:** `docs/http-lazy-file-uploader/01-lazy-file-upload.md`, "Important behaviour" and "Patterns and antipatterns";
`docs/http-lazy-file-uploader/recipes/01-copy-uploads-in-a-background-job.md`, "Pitfalls".

### HTTP-LAZY-03 (block): the worker can read the source, and somebody removes it

**Why:** the job carries names, not bytes. A worker on another host does not see the temporary directory of the web host.
**Choices:** worker on the web host: leave `fs` of the route unset. Worker on another host: set `fs` to a provider that both
reach; the request then copies there first and waits for it. Source kept for a scanner: `deleteAfterUpload: false`, and the
scanner removes it.
**Find:** where the worker runs (deploy files, compose file, docs of the application), the provider of the source, and
`deleteAfterUpload`.
**Break:**
- separate hosts or containers, and the source is the default `os.tmpdir()`;
- `fs` of the route set without need: the slow copy is back in the request;
- `deleteAfterUpload: false` and nobody removes the source.
**Source:** `docs/http-lazy-file-uploader/01-lazy-file-upload.md`, "Important behaviour" and "Best practices".

### HTTP-LAZY-04 (block): a worker consumes the job, and a failed copy is tried again or seen

**Why:** without a worker, or on a connection that drops messages, files wait in the temporary directory for ever. `LazyUploadJob`
has no retry of its own: one network error is the end of the file.
**Find:** in a change that starts to use the uploader look for the worker, the `queue` connection and
`queue.routing.LazyUploadJob`.
**Break:**
- nothing runs `fs-lazy:process` and nothing calls `consume(LazyUploadJob)`;
- the worker does not load the packages of the provider, the transport and the database driver (`system.cli.imports`);
- a remote target and neither `maxRetries` in the route of the job nor `RetryCount` in the emitted values;
- the routing of the application moves the job to the default channel, where a slow copy holds up other jobs;
- the connection has no dead-letter channel, and nothing in the application reads the rows of `LazyUploadJob` with status `dead`.
**Not a break:** a library that only offers the option and documents what the application must run.
**Source:** `docs/http-lazy-file-uploader/02-upload-job-and-worker.md`, "Important behaviour" and "Best practices";
`docs/http-lazy-file-uploader/recipes/01-copy-uploads-in-a-background-job.md`, "Pitfalls".

### HTTP-LAZY-05 (fix): an own uploader or job extends the shipped one in the smallest way

**Why:** a copied uploader loses the removal of the source, the initiator or the options of each route.
**Choices:**

| Need | Way |
| --- | --- |
| copy only | `HttpLazyFileUploader` as it is |
| something before or after the emit, on some routes | a subclass that calls `super.upload(file)` |
| the same on every route | the subclass and `DI.register(Mine).as(HttpLazyFileUploader)` before the first request |
| the job id in the answer | a subclass that emits `LazyUploadJob` itself and returns the id in `Data` |
| more work on the file than a copy | own `FormFileUploader` and own `QueueJob` |

**Find:** read the class next to `HttpLazyFileUploader` and the emitted values next to the fields of `LazyUploadJob`.
**Break:**
- a subclass without `@Injectable()` and `@NewInstance()`, or one that declares `Log` again;
- an own emit without `DeleteAfterUpload`: the source stays;
- an own job without `@Job({ runAs: 'initiator' })`, so the copy runs without the rights of the user;
- an own job without `@NewInstance()` in a worker that runs several at once, or without `RetryCount` for a copy over the network.
**Source:** `docs/http-lazy-file-uploader/03-custom-uploaders-and-jobs.md`, "Replace the uploader for every route", "Write your
own uploader and job" and "Best practices"; `docs/http-lazy-file-uploader/recipes/02-track-each-copy-by-job-id.md`, "Pitfalls".

### HTTP-LAZY-06 (block): the state of a copy is shown only to its owner

**Why:** a job id is not a permission. The row of the job holds file names and errors of other users.
**Find:** a route that takes a job id, and the check between the id and the row.
**Break:** the row is found by id alone; the whole row or its error text is sent.
**Not a break:** `@spinajs/queue-http-progress`, which checks `job:read` on the row.
**Source:** `docs/http-lazy-file-uploader/recipes/02-track-each-copy-by-job-id.md`, "Pitfalls" and "Variations".

### HTTP-LAZY-07 (fix): a request that fails after the upload does not leave a copy without a record

**Why:** the job is emitted before the action starts. When the action then answers 400, the file still goes to the target.
**Find:** every `throw` and every save in an action behind the lazy uploader.
**Break:**
- a check of the caller or of the record in the action, which a policy could do before the file is accepted. A schema of another
  argument does not help: file arguments are read, and the job is emitted, before all others;
- the save of the row can fail, and nothing removes or finds the file;
- several files and a claim that either all or none are stored: when one emit fails, the jobs of the others fail later too.
**Source:** `docs/http-lazy-file-uploader/01-lazy-file-upload.md`, "How it works" and "Important behaviour";
`docs/http/08-file-uploads.md`, "How it works".

## Changes inside the packages

These rules are for a pull request that changes `packages/http/src` or `packages/http-lazy-file-uploader/src`. A static import of
`formidable` or `csv` is HTTP-SERVER-21 in `server.md`. A new or renamed argument is HTTP-CUSTOMARG-20 in `arguments.md`.

### HTTP-UPLOAD-20 (block): a form is parsed once, and an error leaves no file behind

**Why:** the body can be read only once, and each later argument takes its fields from the first parse.
**Find:** in `route-args/FromForm.ts` follow a request with two file fields and one text field, first when all goes well, then
with an error in each step.
**Break:**
- an argument that parses again instead of using `Payload.Form`, or that runs before the file arguments (`Priority` 9999);
- an error path that does not remove the temporary files;
- files that come out in the order they finished, not in the order they were sent;
- a body over the limit that does not answer 413;
- a parser message sent to the client: it quotes the file.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/http/08-file-uploads.md`, "How it works".

### HTTP-UPLOAD-21 (fix): a new upload option does not change the parser by accident

**Why:** all options of a file argument are passed to `formidable` as well. An option with a name that it knows changes the parse.
**Find:** each new field of `IUploadOptions` and of the options of `@CsvFile()` and `@JsonFile()`. Compare its name with the options
of the installed `formidable`.
**Break:** `formidable` has an option with this name and another meaning.
**Source:** `docs/http/08-file-uploads.md`, "`IUploadOptions`".

### HTTP-LAZY-20 (block): the message of the copy job stays readable and carries names only

**Why:** messages of the old version wait in the queue while the new version starts. A path or a credential in a message is stored
in the queue and in the job table.
**Find:** the fields of `LazyUploadJob`, the values of `emit()` in the uploader, and the config of the package.
**Break:**
- a field renamed or removed, or a new field without a default for old messages;
- an absolute path, a signed link or a secret in the values;
- `deleteAfterUpload` no longer `true` by default;
- `@NewInstance()` or `runAs: 'initiator'` removed;
- `queue.routing.LazyUploadJob` or `system.dirs.cli` no longer shipped, or the class renamed: its name is the routing key.
**Source:** `docs/http-lazy-file-uploader/02-upload-job-and-worker.md`, "How it works" and "Important behaviour".

## Features without a rule

- `hashAlgorithm`, `encoding`, `keepExtensions`, `minFileSize`: plain settings. `multiples` has no effect, `enabledPlugins` stays
  unset.
- `maxFields`, `maxFieldsSize`: the defaults are safe, and another value is a choice of the application.
- `__file_upload_default_provider__`: a provider that is not `fsNative` with a `basePath` fails on the first upload.
- Entries of `http.upload.middlewares` with a wrong name: the start fails with `InvalidOption`.
- `LastModifiedDate`, `Hash`, `Data`: data without a wrong use that code shows.
- The options of `spinajs fs-lazy:process`: it takes none that a review can judge.
