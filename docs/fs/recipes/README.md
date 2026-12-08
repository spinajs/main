# fs recipes

Task-first guides to `@spinajs/fs`: named providers, streamed uploads, temp files and zip exports, middlewares, read-only views, wrapping providers, signed links and the CLI.

| Recipe | Use it when |
| --- | --- |
| [Store files by purpose with named providers](01-named-providers.md) | Code should ask for `avatars` or `documents` and never care whether they live on disk or S3 |
| [Store an upload with a size cap, a checksum and a type check](02-store-an-upload.md) | A user uploads a file that must be limited, hashed, type-checked and never overwrite another |
| [Build a zip export in a temp file system](03-zip-export-with-temp-files.md) | A job builds scratch files or an archive that must not pile up |
| [Audit and refuse file actions with a middleware](04-middleware.md) | A rule or an audit trail must cover every file action of every caller |
| [Give code a read-only view of files](05-read-only-view.md) | Some code may read an archive or a template folder but never change it |
| [Add a behaviour to a provider with a wrapper](06-wrapper-provider.md) | One provider needs soft deletes, limits or mapped paths on top of any backend |
| [Share a file with a time-limited link](07-signed-links.md) | A browser should download straight from storage until a set time |
| [Inspect and fix files from the terminal](08-cli.md) | You check providers, look at files or copy data between providers by hand |
