---
"@spinajs/configuration-http": major
---

`SchemaCompileError`, thrown when the schema registered under a slug cannot be compiled, is a `CodedHttpException` with status `500` and the code `configuration.invalid_schema`. `PATCH /configuration/:slug`, `ConfigFileUploads` and your own routes over `validateEntryValue()` all answer the same problem document, and the HTTP error handler logs the error.

Breaking:

- The `500` body of `PATCH /configuration/:slug` is a problem document, also for `Accept: text/html`: read `detail` instead of `error.message`.
- The answer names the slug and the code in production too, where a route over `ConfigFileUploads`, or one that called `validateEntryValue()` without a `catch`, answered the generic `Internal server error`.
- The message is `configuration schema '<slug>' is invalid`. The ajv message moved to `cause`, and in the log to the stack of the entry, under `Caused by:`. The default log layout prints only the message; put `${error:stack}` in `logger.targets[].layout` to see the reason. If your own route catches the error to log `message` and to answer with a text of its own, delete the `catch`.
- The logger `http` writes the entry, no longer `configuration-http`. A logger rule on the old name does not get it.
- `SchemaCompileError` has no `Slug` any more; the slug is in the message.
- `ConfigFileUploads.accept()` and `commit()` throw `SchemaCompileError` instead of a plain `Error` for such a schema.
- `ConfigurationController` has no `Log` any more. A subclass that uses it declares its own with `@Logger()`.

The error for an unregistered file provider keeps the error of the lookup as its `cause`.
