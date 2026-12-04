# Keep templates in storage and edit them without a restart

Name a file provider for your templates and address them as `fs://templates/...`. The same render call then reads from a local folder in development and from S3 or FTP in production, and the `revalidate` cache mode picks up an edited template on the next render.

## When to use

- Templates live outside the deployed code: on a shared disk, in a bucket, or in a folder that support staff edit.
- A template fix must go live without a restart or a redeploy.
- Different deployments keep templates in different places and you want that decided by config, not by code.

## What you need

- Packages: `@spinajs/templates`, `@spinajs/fs`, an engine such as `@spinajs/templates-handlebars`, and for remote storage a provider package such as [`@spinajs/fs-s3`](../../fs-s3/README.md).
- An `fs` config section with a provider for templates. See [Providers and configuration](../../fs/01-providers-and-configuration.md).

## Steps

1. Add a provider named `templates` to `fs.providers`. The name becomes the host part of the URI.
2. Set `templates.cache.mode` to `'revalidate'`, so a compiled template is reused until its source changes.

```ts sample
const config = {
  fs: {
    defaultProvider: 'documents',
    providers: [
      { service: 'fsNative', name: 'documents', basePath: './data/documents' },
      { service: 'fsNative', name: 'templates', basePath: './views' },
    ],
  },
  templates: {
    cache: {
      mode: 'revalidate',
    },
  },
};

export default config;
```

3. Boot the file providers with `await DI.resolve(fsService)` before the first render.
4. Render with `fs://templates/<path>`. The extension at the end still selects the engine.

```ts sample
import '@spinajs/templates-handlebars';
import { DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { Templates } from '@spinajs/templates';

async function main() {
  await DI.resolve(fsService);
  const templates = await DI.resolve(Templates);

  const first = await templates.render('fs://templates/mail/welcome.handlebars', { name: 'Alice' }, 'en');

  // edit ./views/mail/welcome.handlebars now: the next render compiles the new version
  const second = await templates.render('fs://templates/mail/welcome.handlebars', { name: 'Alice' }, 'en');

  console.log(first === second);
}

void main();
```

5. To move templates to another store, change only the provider entry, eg. `service: 'fsS3'` with the bucket options from [S3 file provider](../../fs-s3/01-s3-file-provider.md). The render calls stay the same.

## How it works

Caching engines (handlebars, pug and every `CompiledTemplateRenderer`) keep the compiled template in memory, keyed by the template path. The cache mode decides when that entry is reused:

```mermaid
flowchart TD
  R[render fs://templates/mail/welcome.handlebars] --> M{templates.cache.mode}
  M -- always --> C[compile, store nothing]
  M -- cache --> H{entry exists?}
  H -- yes --> U[reuse entry]
  H -- no --> S[compile and store]
  M -- revalidate --> T[read change token through the provider]
  T --> E{same token as the entry?}
  E -- yes --> U
  E -- no --> S
```

- The change token is the provider's `Version` when it has one, else the modification time and size. For a local path it is `<mtimeMs>|<size>`.
- With no `templates.cache.mode`, the mode follows `configuration.isDevelopment`: `always` in development, `cache` in production.
- A string engine reads an `fs://` template with the provider's `read()`. Pug needs a real file for `include` and `extends`, so it calls `download()`: a local provider returns the path, a remote one downloads a copy first.

Details: [Template sources](../02-template-sources.md) and [Compiled-template cache](../03-compiled-template-cache.md).

## Variations

- **Protect templates from writes.** Put an `fsReadOnly` entry in front of the real provider; it reads from its backend and refuses every write. See [Wrapping providers](../../fs/13-wrapping-providers.md#fsreadonly).
- **Per-tenant overrides.** A `Templates` subclass can try `fs://tenant-<id>/...` first and fall back to `fs://templates/...`. See [Serve per-tenant template overrides](../08-replacing-the-templates-service.md#serve-per-tenant-template-overrides).
- **Detect every edit.** On a filesystem with a coarse modification time, two same-size edits in one tick share a token. Override `changeToken()` to hash the content: [Revalidate by content hash](../03-compiled-template-cache.md#change-token-revalidate-by-content-hash).
- **One engine always fresh.** Override the protected `CacheMode` getter in a renderer subclass to pin it to `'always'`, eg. for a template editor preview, while the others cache. See [Pin one engine to `always`](../03-compiled-template-cache.md#pin-one-engine-to-always-while-others-cache).
- **Templates in a database or CMS.** Override `resolveContent()` in your renderer. See [Source loading](../02-template-sources.md#source-loading-read-templates-from-your-own-store).

## Pitfalls

- **A bare path never goes through a provider.** `./views/mail/welcome.handlebars` is read from local disk, relative to the working directory, even when `fs.defaultProvider` points elsewhere. Use the `fs://` form.
- **An unknown provider name rejects the render.** `fs://templats/...` fails with the error from `@spinajs/fs`, as does a render before `fsService` has booted.
- **`revalidate` costs one `stat()` per render.** For a remote provider that is a network call. Keep the default `cache` where templates change only with a deploy.
- **A failed `stat()` serves the stale template.** `revalidate` prefers the cached entry and logs `Cannot stat template ...` on the `renderer` logger.
- **The cache is never evicted.** Build template paths from a fixed set of names, never from user input or timestamps.
- **Pug `include` on a remote provider** resolves next to the downloaded copy, where the included file is missing. Keep pug templates that include other files on a local provider.

## See also

- [Template sources](../02-template-sources.md)
- [Compiled-template cache](../03-compiled-template-cache.md)
- [File operations](../../fs/02-file-operations.md)
- [Render a template to a string or a file](01-render-a-template.md)
