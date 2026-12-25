import { defaultMigrationDirs, effectiveManifestOf } from '@spinajs/configuration';
import { Configuration, normalizeEnvironment } from '@spinajs/configuration-common';
import { AsyncService, Autoinject, Container, DI, Injectable } from '@spinajs/di';
import type { Class, ClassInfo, IContainer } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { migrationScanGlobs } from '@spinajs/manifest';
import _ from 'lodash';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { extractMigrationDescriptor } from './descriptor.js';
import { OrmException } from './exceptions.js';
import { OrmMigration } from './interfaces.js';
import { MIGRATION_DI_SOURCE } from './migration-environment.js';
import { MIGRATION_FILE_REGEXP } from './symbols.js';
import { MIGRATIONS } from './tokens.js';

/**
 * Fallback for `system.dirs.migrations` while that list is empty - see the comment on it
 * in `config/orm.ts` for why the defaults live here rather than shipping in the config value
 * itself. One entry per build layout a project might have been compiled to; a migration found at the same relative
 * path in more than one is imported once, from the first directory whose copy imports.
 */
export const DEFAULT_MIGRATION_DIRS: string[] = defaultMigrationDirs();

/**
 * `env` ( normalized `process.env.APP_ENV` ) is interpolated straight into a glob pattern in
 * `FilesystemMigrationSource.getMigrations()` - a plain identifier-ish token only, so it cannot
 * carry glob metacharacters (`{`, `[`, `!`, `*`, a path separator, ...) into a pattern nobody wrote.
 */
export const SAFE_ENV_NAME_REGEXP = /^[A-Za-z0-9_-]+$/;

/**
 * Supplies migration types to `Orm`.
 *
 * Sources only DISCOVER migrations ( type + origin file ) - they never construct or run them.
 * `Orm` merges every registered source, resolves each migration's environment, dedupes and
 * registers what is left.
 *
 * To plug in another discovery mechanism ( a plugin manifest, a remote registry ) implement this
 * class and decorate it `@Injectable(MigrationSource)`.
 */
export abstract class MigrationSource extends AsyncService {
  public abstract getMigrations(): Promise<Array<ClassInfo<OrmMigration>>>;
}

/**
 * Discovers migrations by scanning the directories configured at `system.dirs.migrations`.
 *
 * Two globs per directory: unsuffixed files, which belong to every environment, and files carrying
 * this environment's tag. Files belonging to another environment are never MATCHED, and therefore
 * never imported - which is the whole point rather than an optimization. Importing a migration
 * fires its `@Migration` decorator, which registers the class into `__migrations__`, and
 * `DiRegistryMigrationSource` would then hand it back no matter what filter ran afterwards.
 *
 * This is also why `@ListFromFiles` from `@spinajs/reflection` is not used here: it imports
 * everything it lists, and its glob is fixed at decoration time while the environment is only
 * known at runtime.
 */
@Injectable(MigrationSource)
export class FilesystemMigrationSource extends MigrationSource {
  @Logger('ORM')
  protected Log: Log;

  @Autoinject()
  protected Configuration: Configuration;

  @Autoinject(Container)
  protected Container: IContainer;

  public async getMigrations(): Promise<Array<ClassInfo<OrmMigration>>> {
    // ManifestMigrationSource is the only file-backed source in require mode
    if (effectiveManifestOf(this.Container)?.settings.mode === 'require') {
      return [];
    }

    const configured = this.Configuration.get<string[]>('system.dirs.migrations');

    // a configured value REPLACES the defaults rather than adding to them - the config key itself
    // ships empty for exactly this reason, see `config/orm.ts`.
    //
    // Whether this scan is running over a directory the OPERATOR named, or one we guessed, is
    // carried down to the `.js`-import-failure handler below rather than recomputed there: it is
    // the same "configured vs fallback" split as the line above, and re-deriving it from `dirs`
    // itself later would have to somehow tell "the operator configured exactly the default list"
    // apart from "nothing was configured" - which is not recoverable once the two are merged.
    const isConfigured = configured.length > 0;
    const dirs = isConfigured ? configured : [...DEFAULT_MIGRATION_DIRS];

    const env = normalizeEnvironment(this.Configuration.get<string>('process.env.APP_ENV', undefined));

    // `env` is interpolated straight into the glob below - an APP_ENV containing `{`, `[`, `!`,
    // `*` or a path separator would stop being a literal tag and become pattern syntax, silently
    // matching zero files (or the wrong ones) instead of the ones this environment owns. Refused
    // rather than escaped: a deployment whose APP_ENV cannot be a plain identifier has a bigger
    // problem than this scan, and failing loudly here is what surfaces it.
    if (!SAFE_ENV_NAME_REGEXP.test(env)) {
      throw new OrmException(`APP_ENV '${env}' is not a plain identifier ( letters, digits, '_' or '-' only ) and cannot be used to build the migration discovery glob safely - refusing to scan rather than silently matching the wrong files.`);
    }

    // `!(*.*)` - a basename with no dot at all, so it also excludes `*.d.ts` for free. `mts`, `cts`,
    // `cjs` and `mjs` join `ts`/`js` because an app may author migrations in any of them.
    const patterns = migrationScanGlobs(env);
    const { default: glob } = await import('glob');

    const files = _.uniq(dirs)
      .filter((d) => {
        if (fs.existsSync(d) && fs.statSync(d).isDirectory()) {
          return true;
        }

        this.Log.trace({ dir: d }, 'Migration directory ${dir} does not exist - skipped');
        return false;
      })
      .flatMap((d) =>
        patterns
          .flatMap((p) => glob.sync(path.join('.', p).replace(/\\/g, '/'), { cwd: d, absolute: true }))
          .map((f) => {
            const file = path.normalize(path.resolve(f));
            const relative = path.relative(d, file).replace(/\\/g, '/');

            return { file, key: relative.slice(0, relative.length - path.extname(relative).length) };
          }),
      );

    const result: Array<ClassInfo<OrmMigration>> = [];

    // `src/migrations/X.ts` and `lib/migrations/X.js` are two builds of one migration: importing both makes two classes
    // of one name, which the DI reports as a collision. Configured directories are all imported, so a real collision
    // between two folders an operator named is still reported.
    const importedKeys = new Set<string>();

    // the same file is reachable from two configured directories ( `lib/migrations` and a path
    // that resolves to it ), and importing it twice would report the same class twice
    for (const { file, key } of _.uniqBy(files, 'file')) {
      if (!isConfigured && importedKeys.has(key)) {
        this.Log.trace({ file }, 'Migration file ${file} was already imported from an earlier default directory - skipped');
        continue;
      }

      this.Log.trace({ file }, 'Loading migration file ${file}');

      let module: Record<string, unknown>;

      try {
        module = (await DI.__spinajs_require__(file)) as Record<string, unknown>;
      } catch (err) {
        if (path.extname(file) === '.ts') {
          // reachable in normal operation: the default directories include `src/migrations`, so a
          // compiled deployment tries the `.ts` copy of every migration and fails to import under
          // a plain JS runtime. The `.js` copy is found by the same scan, so this is routine, not
          // a problem - throwing would make a shipped default take the boot down
          this.Log.trace({ error: err, file }, 'Could not load migration file ${file}');
          continue;
        }

        // a compiled migration ( `.js` - the only other extension the glob above ever emits ) that
        // fails to import is not the same case as a `.ts` casualty above - a syntax error, a broken
        // relative import, a module body that throws. Whether that is tolerated now depends on WHO
        // named this directory:
        //
        // - a CONFIGURED directory is one the operator wrote into `system.dirs.migrations`
        //   themselves. A file in it that will not load is their bug, in a place they told us to
        //   look - swallowing it down to a warning would let discovery report "no pending
        //   migrations" and let a deployment proceed against an unmigrated schema, so this case is
        //   not tolerated: throw, with the original error chained so the stack survives.
        // - a FALLBACK directory is one WE guessed ( `DEFAULT_MIGRATION_DIRS` ). Nobody asked us to
        //   scan it, so a file in it that fails to import is not our place to kill the boot over -
        //   warn loudly, naming the file and the fact that it was NOT registered, and move on to
        //   the rest of the scan.
        if (isConfigured) {
          throw new OrmException(`Could not load migration file ${file}`, undefined, undefined, undefined, err);
        }

        this.Log.warn({ error: err, file }, 'Could not load migration file ${file} from a fallback migration directory - this migration was NOT registered');
        continue;
      }

      importedKeys.add(key);

      result.push(...this.migrationsExportedBy(file, module));
    }

    return result;
  }

  /** The `OrmMigration` subclasses `module` exports whose class name carries a migration timestamp. */
  protected migrationsExportedBy(file: string, module: Record<string, unknown>): Array<ClassInfo<OrmMigration>> {
    const result: Array<ClassInfo<OrmMigration>> = [];

    for (const [name, exported] of Object.entries(module)) {
      if (typeof exported !== 'function' || !(exported.prototype instanceof OrmMigration)) {
        continue;
      }

      const className = (exported as Class<OrmMigration>).name || name;

      // The same anchor `parseMigrationFileEnv` reads a file's own tag through: a class whose
      // name carries no `_yyyy_MM_dd_HH_mm_ss` timestamp is not a migration, however it got
      // harvested - a shared abstract base class living directly in a scanned directory
      // (`BaseSeedMigration.ts`), or a barrel (`index.ts`) that re-exports one from elsewhere.
      // Without this gate, `Orm.registerMigration` throws on it later, naming this FILE - the
      // barrel or the base class's own file, never a migration anyone meant to register - and
      // takes the whole boot down. Skipped here instead, at trace.
      if (!MIGRATION_FILE_REGEXP.test(className)) {
        this.Log.trace({ file, className }, '${file} exports ${className}, which extends OrmMigration but carries no _yyyy_MM_dd_HH_mm_ss timestamp - not a migration, skipped');
        continue;
      }

      result.push({ file, name: className, type: exported as Class<OrmMigration> });
    }

    return result;
  }
}

/**
 * Discovers migrations registered in the DI container under `__migrations__` - which is what the
 * `@Migration` decorator does, so this covers every migration reached by IMPORT: a package
 * re-exporting its migrations from `index.ts`, a test declaring one inline, or a file this
 * process's `FilesystemMigrationSource` has just imported.
 *
 * The origin file is the path `@Migration` captured off the stack, and the sentinel
 * `MIGRATION_DI_SOURCE` when that capture came back empty.
 */
@Injectable(MigrationSource)
export class DiRegistryMigrationSource extends MigrationSource {
  public async getMigrations(): Promise<Array<ClassInfo<OrmMigration>>> {
    const types = (DI.getRegisteredTypes<OrmMigration>(MIGRATIONS.key) ?? []) as Array<Class<OrmMigration>>;

    return types.map((type) => {
      // chain-walking is fine here without being load-bearing: every entry in `__migrations__` is
      // a class `@Migration()` was applied to directly, so "chain" and "own" always agree - see
      // the note on `extractMigrationDescriptor`.
      const descriptor = extractMigrationDescriptor(type);

      return { file: descriptor?.SourceFile ?? MIGRATION_DI_SOURCE, name: type.name, type };
    });
  }
}
