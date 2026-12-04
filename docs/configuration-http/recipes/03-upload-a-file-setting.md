# Let admins upload a file as a setting

Some settings are files: a mail template, a price list, an offer calculator. Declare the setting as a `file` entry with its rules, write one upload route around `ConfigFileUploads`, and admins can replace the file at runtime, with every version kept and a one-call restore.

## When to use

- A template or a data file changes more often than you deploy.
- Uploaded files must pass checks before the app uses them: size, extension, detected content type, and a content check of your own.
- You need an upload history and a way back to an earlier file.

## What you need

- Packages: `@spinajs/configuration-http`, `@spinajs/configuration-db-source`, `@spinajs/http`, `@spinajs/fs`, `@spinajs/authz`, `@spinajs/authz-http`, `@spinajs/orm`.
- An `@spinajs/fs` provider for the files, here `fs-templates` ([Providers and configuration](../../fs/01-providers-and-configuration.md)):

```json
{ "fs": { "providers": [{ "service": "fsNative", "name": "fs-templates", "basePath": "./data/templates" }] } }
```

- A table for the history, here `config_file_versions` with `Id`, `Slug`, `FileName`, `OriginalName`, `Hash`, `UploadedBy`. Create it with your own migration.

## Steps

1. Write a `ConfigFileValidator` for what `meta.file` cannot express. Give it a `ServiceName`, so the name stored in the database survives a class rename. Throw `ValidationFailed`: its message reaches the admin as a `400`.
2. Declare the setting with `type: 'file'` and `meta.file`: the provider, the allowed extensions and content types, the size limit and the validator name.
3. Write the route. Load the entry as `SYSTEM`, check the caller's `configuration:update` on it, then run `accept` → record the version → `commit`. Call `discard` when the record fails, so no file sits on the provider without a history row.
4. Add a restore route: `commit` an earlier stored name.

```ts sample
import { readFile, rm } from 'node:fs/promises';
import { BaseController, BasePath, File, Get, Ok, Param, Post } from '@spinajs/http';
import type { IUploadedFile } from '@spinajs/http';
import { Access, CurrentPrincipal } from '@spinajs/authz-http';
import { SYSTEM, authz } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { ValidationFailed } from '@spinajs/validation';
import { ConfigFileValidator, DbConfig, SHARED_SCOPE } from '@spinajs/configuration-db-source';
import type { IConfigFileCandidate } from '@spinajs/configuration-db-source';
import { ConfigFileUploads } from '@spinajs/configuration-http';

@Injectable(ConfigFileValidator)
export class MailTemplateValidator extends ConfigFileValidator {
  public readonly ServiceName = 'mail.template';

  public async validate(file: IConfigFileCandidate, entry: DbConfig): Promise<void> {
    const html = await readFile(file.localPath, 'utf8');
    const missing = ['{{name}}', '{{activationLink}}'].filter((p) => !html.includes(p));
    if (missing.length > 0) {
      throw new ValidationFailed(`${entry.Label ?? entry.Slug} is missing ${missing.join(', ')}`, []);
    }
  }
}

export class MailSettings {
  @Config('mail.welcomeTemplate', {
    defaultValue: 'welcome.html',
    expose: true,
    exposeOptions: {
      type: 'file',
      group: 'mail',
      label: 'Welcome mail template',
      meta: {
        file: { fs: 'fs-templates', extensions: ['html'], mimeTypes: ['text/html'], maxSize: 256 * 1024, validator: 'mail.template' },
      },
    },
  })
  protected WelcomeTemplate!: string;
}

@Connection('default')
@Model('config_file_versions')
export class ConfigFileVersion extends ModelBase<ConfigFileVersion> {
  @Primary()
  public Id!: number;
  public Slug!: string;
  public FileName!: string;
  public OriginalName!: string;
  public Hash!: string;
  public UploadedBy!: string;
}

@BasePath('configuration-files')
export class ConfigurationFilesController extends BaseController {
  @Autoinject()
  protected Uploads!: ConfigFileUploads;

  @Post(':slug')
  @Access('configuration:update')
  public async upload(@CurrentPrincipal() caller: Principal, @Param() slug: string, @File() file: IUploadedFile) {
    const entry = await this.entryFor(caller, slug);
    if (!entry) {
      // accept() has not run, so the temp file is still ours to remove
      await rm(file.OriginalFile.filepath, { force: true });
      throw new ResourceNotFound(`configuration entry ${slug} not found`);
    }

    const accepted = await this.Uploads.accept(entry, file);
    try {
      await ConfigFileVersion.insert({
        Slug: entry.Slug,
        FileName: accepted.fileName,
        OriginalName: accepted.originalName,
        Hash: accepted.hash,
        UploadedBy: String(caller.id),
      });
    } catch (err) {
      await this.Uploads.discard(accepted);
      throw err;
    }

    await this.Uploads.commit(entry, accepted.fileName);
    return new Ok({ Slug: entry.Slug, Value: accepted.fileName });
  }

  @Get(':slug/versions')
  @Access('configuration:update')
  public async versions(@CurrentPrincipal() caller: Principal, @Param() slug: string) {
    if (!(await this.entryFor(caller, slug))) {
      throw new ResourceNotFound(`configuration entry ${slug} not found`);
    }
    return new Ok(await ConfigFileVersion.where({ Slug: slug }));
  }

  @Post(':slug/restore/:version')
  @Access('configuration:update')
  public async restore(@CurrentPrincipal() caller: Principal, @Param() slug: string, @Param() version: number) {
    const entry = await this.entryFor(caller, slug);
    const previous = await ConfigFileVersion.where({ Id: version, Slug: slug }).first();
    if (!entry || !previous) {
      throw new ResourceNotFound(`configuration file version ${version} of ${slug} not found`);
    }

    await this.Uploads.commit(entry, previous.FileName);
    return new Ok({ Slug: entry.Slug, Value: previous.FileName });
  }

  /** The shared row, as ConfigurationController serves it; `undefined` when missing or refused, so slugs cannot be probed. */
  private async entryFor(caller: Principal, slug: string): Promise<DbConfig | undefined> {
    const service = authz();
    const entry = await service.runAs(SYSTEM, 'configuration-files:load', async () =>
      DbConfig.where('Slug', slug).where('Scope', SHARED_SCOPE).first(),
    );
    if (!entry) return undefined;
    const allowed = await service.can(caller, 'configuration:update', { type: 'configuration', id: String(entry.Id) }, entry);
    return allowed ? entry : undefined;
  }
}
```

5. Upload a file as `multipart/form-data` with the field `file` to `POST /configuration-files/mail.welcomeTemplate`. The answer carries the stored name:

```json
{ "Slug": "mail.welcomeTemplate", "Value": "welcome-20261204-101530.html" }
```

6. Read the current file where the app sends mail: `@Config('mail.welcomeTemplate')` gives the stored name, `getFs('fs-templates').read(name, 'utf8')` its content.

## How it works

`accept(entry, file)` runs, in order: the built-in rules of `meta.file` (name length, extension length, size, extension, content-detected mime type), your validator, the slug schema check of the generated stored name, an existence check, and an exclusive upload to the provider. It always removes the multipart temp file and never changes `Value`. `commit(entry, fileName)` validates the name like a `PATCH` value and writes `Value`; `discard(accepted)` removes an accepted file and never throws.

```mermaid
sequenceDiagram
  participant R as Upload route
  participant U as ConfigFileUploads
  participant V as MailTemplateValidator
  participant F as fs-templates
  participant H as config_file_versions
  R->>U: accept(entry, file)
  U->>V: validate(candidate, entry)
  U->>F: upload(temp file, stored name, exclusive)
  U-->>R: accepted file
  R->>H: insert version
  alt insert failed
    R->>U: discard(accepted)
  else inserted
    R->>U: commit(entry, stored name)
  end
```

The stored name is `<base>-<yyyyMMdd-HHmmss>.<ext>` in UTC, so an upload never overwrites an earlier one. The full step list, the errors and their status codes are on [File uploads](../05-file-uploads.md); validators are explained on [File validators](../06-file-validators.md).

## Variations

- **Skip identical re-uploads.** `accepted.hash` is the sha256 of the content. Compare it with the last version's `Hash`, and `discard` the new file instead of recording a duplicate.
- **Restrict the stored name further.** A slug schema, eg. `{ "$id": "mail.welcomeTemplate", "type": "string", "pattern": "\\.html$" }`, applies on `accept` and `commit` ([Value schemas](../03-value-schemas.md)).
- **Act after every change.** Subclass `ConfigFileUploads`, override `commit`, call `super.commit` and notify or clear a cache; register the subclass with `@Injectable(ConfigFileUploads)` ([Customizing the upload service](../07-upload-service-customization.md)).
- **Store the files elsewhere.** `meta.file.fs` names any `@spinajs/fs` provider, an S3 one included.

## Pitfalls

- **Declare `@File()` without an `fs` option.** `accept` reads the formidable temp file. With `fs` set, `@spinajs/http` copies the file to that provider and deletes the temp file before your route runs.
- **Anything before `accept` owns the temp file.** A refusal before `accept` (here a missing or refused entry) must remove `file.OriginalFile.filepath` itself.
- **Commit last.** Committing before the history insert leaves `Value` pointing at a file nobody recorded when the insert fails.
- **`PATCH /configuration/:slug` is not a file upload.** It changes `Value` without moving files; route every file change through `commit`.
- **Two uploads of the same name in one second.** The second is refused with `400` `ConfigFileRejected`; the client retries.
- **Turn parser errors into `ValidationFailed`.** Any other error thrown by a validator answers `500`, also for a file the admin simply got wrong.

## See also

- [File uploads](../05-file-uploads.md)
- [File validators](../06-file-validators.md)
- [Customizing the upload service](../07-upload-service-customization.md)
- [File entries and validators](../../configuration-db-source/05-file-entries-and-validators.md)
- [File uploads in `@spinajs/http`](../../http/08-file-uploads.md)
- [Control who reads and changes settings](02-control-access-to-settings.md)
