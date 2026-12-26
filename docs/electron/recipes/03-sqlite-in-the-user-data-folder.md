# Keep app data in a SQLite file in the user data folder

Store the app's data in a SQLite file under Electron's per-user data folder, create its tables on first launch, and let the renderer read and write it through a main-process service. The database is opened only in the main process; the renderer never sees SQL.

## When to use

- A desktop app keeps notes, documents, history or a local cache, one database per OS user.
- The app has no deploy step: the installed app must create and upgrade its own tables.

## What you need

- Packages: `@spinajs/electron`, `@spinajs/orm`, `@spinajs/orm-sqlite`, `@spinajs/configuration`, `@spinajs/log`, `@spinajs/di`, and `electron` in your app
- A main process, preload and renderer set up as in [Boot SpinaJS in the Electron main process](01-boot-in-the-main-process.md)
- The `sqlite3` native module built for your Electron version (for example with `@electron/rebuild`)

## Steps

1. Add the connection to `config/db.js`. `${electron-path:userData}` is replaced with `app.getPath('userData')` when the driver opens the file.

```js
export default {
  db: {
    DefaultConnection: 'notes',
    Connections: [
      {
        Name: 'notes',
        Driver: 'orm-driver-sqlite',
        Filename: '${electron-path:userData}/notes.sqlite',
        ForeignKeys: true,
      },
    ],
  },
};
```

2. Write the migration, the model and a facade service in main. The facade validates the renderer's input and returns plain objects.

```ts sample
import '@spinajs/log';
import '@spinajs/electron';
import '@spinajs/orm-sqlite';
import { Injectable } from '@spinajs/di';
import { Connection, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary } from '@spinajs/orm';

@Migration('notes')
export class CreateNotes_2026_12_13_10_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('notes', (table) => {
      table.increments('Id');
      table.string('Title', 200).notNull();
      table.text('Body');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('notes').ifExists();
  }
}

@Connection('notes')
@Model('notes')
export class Note extends ModelBase<Note> {
  @Primary()
  public Id: number;

  public Title: string;

  public Body: string;
}

export interface INote {
  id: number;
  title: string;
  body: string;
}

const toNote = (note: Note): INote => ({ id: note.Id, title: note.Title, body: note.Body ?? '' });

@Injectable()
export class NotesService {
  public async list(): Promise<INote[]> {
    const notes = await Note.query().orderByDescending('Id').take(100);
    return notes.map(toNote);
  }

  public async add(title: unknown, body: unknown): Promise<INote> {
    if (typeof title !== 'string' || title.trim() === '' || title.length > 200) {
      throw new Error('Title must be 1 to 200 characters');
    }

    const note = await Note.create({ Title: title.trim(), Body: typeof body === 'string' ? body : '' });
    return toNote(note);
  }

  public async remove(id: unknown): Promise<void> {
    if (!Number.isInteger(id)) {
      throw new Error('Note id must be an integer');
    }

    await Note.destroy(id);
  }
}
```

3. Boot the database in the main process before the first window: resolve `Configuration`, create the user data folder, apply pending migrations, then resolve the service.

```ts sample
import '@spinajs/log';
import '@spinajs/electron';
import '@spinajs/orm-sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { resolveMigrationTool } from '@spinajs/orm';
import { app } from 'electron';

export async function bootDatabase(): Promise<void> {
  await DI.resolve(Configuration, [{ cfgCustomPaths: [join(app.getAppPath(), 'config')] }]);

  // SQLite creates the file on connect, not its folder.
  mkdirSync(app.getPath('userData'), { recursive: true });

  // Must run before anything else resolves the Orm.
  const migrator = await resolveMigrationTool();
  await migrator.migrate();

  // The tool's Orm skipped the table check; run it now that the tables exist.
  if (migrator.Orm.StrictTableCheck) {
    await migrator.Orm.reloadTableInfo({ strict: true });
  }
}
```

Import the module with the migration and `NotesService` before you call `bootDatabase()`: `@Migration()` and `@Model()` register the classes when their module loads.

4. Allow the service in the preload, next to `Configuration` and `Log`, as in [Expose a main-process service to the renderer](02-expose-a-service-to-the-renderer.md#steps):

```ts
const allowedServices: Record<string, readonly string[]> = {
  Configuration: ['get'],
  Log: ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'security', 'success'],
  NotesService: ['list', 'add', 'remove'],
};
```

5. Call it from the renderer through a proxy with the same name.

```ts
import '@spinajs/electron';
import { DI, Singleton } from '@spinajs/di';

interface INote {
  id: number;
  title: string;
  body: string;
}

@Singleton()
export class NotesService {
  public list(): Promise<INote[]> {
    return window.ipc.__spinaJsIpcBridge.call<INote[]>('list', 'NotesService', []);
  }

  public add(title: string, body: string): Promise<INote> {
    return window.ipc.__spinaJsIpcBridge.call<INote>('add', 'NotesService', [], title, body);
  }

  public remove(id: number): Promise<void> {
    return window.ipc.__spinaJsIpcBridge.call<void>('remove', 'NotesService', [], id);
  }
}

const notes = await DI.resolve(NotesService);
await notes.add('Groceries', 'Milk, bread, coffee');

for (const note of await notes.list()) {
  console.log(note.id, note.title);
}
```

## How it works

1. Importing `@spinajs/electron` in main registers `ElectronPathVariables` as a config variable named `electron-path`. `SqliteOrmDriver.connect()` passes `Filename` through `format()`, which replaces `${electron-path:userData}` with `app.getPath('userData')`. See [Electron path variables](../06-electron-path-variables.md).
2. `resolveMigrationTool()` boots the `Orm` with the migration check off and returns an `OrmMigrator`. `migrate()` applies the pending migrations under a run lock and runs their `data()` seeds. The `Orm` it booted is the one every later `DI.resolve(Orm)` and model call uses. See [Running migrations](../../orm/31-running-migrations.md#deploying-migrations).
3. On every later launch `migrate()` finds nothing pending; a new version of the app ships a new migration class and the same call applies it.
4. The renderer's `call('list', 'NotesService', [])` reaches `NotesService.list()` in main, as `SYSTEM` when the app boots authz. Model queries run only in main, where the real SQLite driver is. See [Main process IPC bridge](../01-main-process-bridge.md#async-service-call-call).

## Variations

- **Several writes as one unit.** Run them in a transaction inside the facade method; the renderer cannot hold a transaction over IPC. See [Run writes in a transaction](../../orm/recipes/04-run-writes-in-a-transaction.md).
- **Read-only SQL from the renderer.** The renderer ORM bridge forwards `executeOnDb(sql, params, QueryContext.Select)` to the main connection. Allow it in the preload with `callOnOrmConnection` limited to `notes: ['executeOnDb']` only for trusted windows: the main side runs any statement it gets, writes included. See [Renderer ORM bridge](../05-renderer-orm.md).
- **A portable install.** Point `Filename` at `${electron-path:cwd}/data/notes.sqlite` to keep the database next to the executable. The install folder is often read-only; check that it is writable before you choose this.
- **More about the driver.** Foreign keys, read handles, transactional DDL and error classes are in [Set up a SQLite database file](../../orm-sqlite/recipes/01-set-up-a-database-file.md).

## Pitfalls

- **`npx spinajs migrate-up` on this config.** The CLI runs in plain Node, where `electron-path` is not registered. `format()` replaces an unknown variable with an empty string, so `Filename` becomes `/notes.sqlite`. Migrate from inside the app, as in step 3, or give the CLI a config with a plain path.
- **Resolving the `Orm` before the migration.** Anything that resolves the `Orm` first (a service with `@Autoinject() Orm`, a model query) boots it with the migration check on: the boot fails with `PendingMigrationsException`, and `resolveMigrationTool()` refuses an `Orm` that did boot. Call `bootDatabase()` first.
- **Model queries in the renderer.** The renderer `Orm` uses `RendererOrmDriverBridge`, whose `execute()` returns the driver, not rows. A model query in the renderer resolves with that driver instead of rows. Keep model code in main.
- **Returning models.** A `Note` is a class instance with ORM state; return plain objects, as `toNote()` does.
- **`sqlite3` built for Node, not Electron.** The native module must match Electron's ABI, or the driver fails to load when `@spinajs/orm-sqlite` is imported.
- **Two copies of the app.** Both open the same file. Use Electron's `app.requestSingleInstanceLock()` when only one copy should run.

## See also

- [Electron path variables](../06-electron-path-variables.md)
- [Renderer ORM bridge](../05-renderer-orm.md)
- [Migrations](../../orm/10-migrations.md)
- [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md)
- [Set up a SQLite database file](../../orm-sqlite/recipes/01-set-up-a-database-file.md)
- [Expose a main-process service to the renderer](02-expose-a-service-to-the-renderer.md)
