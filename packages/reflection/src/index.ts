import * as fs from 'fs';
import * as path from 'path';
import { Configuration } from '@spinajs/configuration-common';
import { Class, ClassInfo, DI, IContainer } from '@spinajs/di';
import { Exception } from '@spinajs/exceptions';
import { _check_arg, _is_string, _non_empty, memoizeAsync } from '@spinajs/util';
import { Log } from '@spinajs/log-common';
import { InternalLoggerProxy } from '@spinajs/internal-logger';

export * from 'typescript-mix';
export * from './manifest.js';
import { listFromManifest, MANIFEST_SECTIONS, resolveListed } from './manifest.js';
import { manifestOf, manifestSettingsOf } from '@spinajs/configuration';
import type { ListOptions } from './manifest.js';

/**
 * Exception thrown when some error during reflection occurs
 */
export class ReflectionException extends Exception {}

const NO_SETTINGS = {};

/** Imported on the first directory scan, so importing reflection or listing from the manifest does not load it. */
async function loadGlob(configPath: string): Promise<typeof import('glob')> {
  try {
    return (await import('glob')).default;
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_MODULE_NOT_FOUND' && String((err as Error).message).includes("'glob'")) {
      throw new ReflectionException(`Scanning the directories of ${configPath} needs the optional peer dependency \`glob\`: install it, or list from the manifest ( system.manifest.mode )`, err);
    }
    throw err;
  }
}

/**
 * Returns resolved instances of classes from specified files.
 * It automatically checks if should resolve promise or not, calls resolve strategy, checks if should return new or signleton etc, resolves
 * dependencies etc.
 *
 * @param filter - files to look at, uses glob pattern to search
 * @param configPath - dir paths taken from app config eg. "system.dirs.controllers". Path MUST be avaible in configuration
 * @param options - `manifest`: the manifest section to list instead of scanning. Without it, `configPath` picks the
 *   section through `MANIFEST_SECTIONS`, but only when no `typeMatcher` is given: the manifest names each class, so a
 *   matcher would be ignored.
 *
 * The scanned dirs come from the root container's Configuration; the manifest and its effective mode from the
 * decorated instance's container lineage. The result is cached per decorated property and effective manifest
 * settings, so an app booted with another mode lists again. A failed listing is not cached.
 */
export function ResolveFromFiles(filter: string, configPath: string, typeMatcher?: (fileName: string, exportName: string) => string, options: ListOptions = {}) {
  return _listOrResolveFromFiles(filter, configPath, false, typeMatcher, options);
}

/** Like `ResolveFromFiles`, without resolving the classes. */
export function ListFromFiles(filter: string, configPath: string, typeMatcher?: (fileName: string, exportName: string) => string, options: ListOptions = {}) {
  return _listOrResolveFromFiles(filter, configPath, true, typeMatcher, options);
}

/**
 * A package's config lists every place its build may be installed ( the app's node_modules and the one above it ),
 * so one of them is missing on most runs. A directory outside node_modules is one the application configured.
 */
function isInstalledPackageDir(directory: string) {
  return path.normalize(directory).split(/[\\/]/).includes('node_modules');
}

function _listOrResolveFromFiles(
  filter: string,
  configPath: string,
  noResolve: boolean,
  typeMatcher?: (fileName: string, exportName: string) => string,
  options: ListOptions = {},
) {
  return (target: any, propertyKey: string | symbol) => {
    _check_arg(_is_string(), _non_empty())(filter, 'filter');
    _check_arg(_is_string(), _non_empty())(configPath, 'configPath');

    // Keyed by the settings' content and the loaded manifest: every app registers its own settings object, and an
    // identity key would make a second app with the same mode re-resolve what the first one already listed.
    const cache = new Map<string, WeakMap<object, Promise<Array<ClassInfo<any>>>>>();

    const getter = function (this: { Container?: IContainer } | undefined) {
      const owner = this?.Container;
      const container = owner ?? DI.RootContainer;
      const settingsKey = JSON.stringify(manifestSettingsOf(container) ?? null);
      let byManifest = cache.get(settingsKey);
      if (!byManifest) {
        byManifest = new WeakMap();
        cache.set(settingsKey, byManifest);
      }
      const manifestKey = manifestOf(container) ?? NO_SETTINGS;
      return memoizeAsync(byManifest, manifestKey, () => _loadInstances(owner));
    };

    Object.defineProperty(target, propertyKey, {
      enumerable: true,
      get: getter,
    });

    async function _loadInstances(owner: IContainer | undefined): Promise<Array<ClassInfo<any>>> {
      const config = DI.get(Configuration);
      if (!config) {
        throw new ReflectionException(`Cannot scan files for ${configPath}: Configuration is not resolved, call DI.resolve(Configuration) first`);
      }

      // resolving the abstract Log from log-common only works when some loaded
      // module has registered an implementation ( importing @spinajs/log does
      // that as a side effect ) — this package cannot import it itself due to a
      // tsconfig reference cycle, so fall back to the pre-logger proxy
      const logger = DI.check(Log) ? DI.resolve(Log, ['reflection']) : DI.resolve(InternalLoggerProxy, ['reflection']);

      const resolved = (listed: Array<ClassInfo<any>>) =>
        noResolve ? listed : resolveListed(listed, (err, ci) => logger.error({ error: err, type: ci.name, file: ci.file }, 'Cannot resolve type ${type} from file ${file}'));

      const section = options.manifest ?? (typeMatcher ? undefined : MANIFEST_SECTIONS[configPath]);
      if (section) {
        const listed = await listFromManifest(owner ?? DI.RootContainer, section);
        if (listed) {
          return resolved(listed);
        }
      }

      let directories = config.get<string[]>(configPath);

      if (!directories || directories.length === 0) {
        return [];
      }

      if (!Array.isArray(directories)) {
        directories = [directories];
      }

      const glob = await loadGlob(configPath);

      const fPromises = [...new Set(directories)]
        .filter((d: string) => {
          const exists = fs.existsSync(path.normalize(d));
          if (!exists) {
            if (isInstalledPackageDir(d)) {
              logger.debug({ directory: d }, 'Directory ${directory} not exists');
            } else {
              logger.warn({ directory: d }, 'Directory ${directory} not exists');
            }
          }
          return exists && fs.statSync(d).isDirectory();
        })
        .flatMap((d: string) => glob.sync(path.join('.', filter).replace(/\\/g, '/'), { cwd: d, absolute: true }))
        .flatMap((f: string) => {
          logger.trace({ file: f }, 'Loading file ${file}');

          const load = DI.__spinajs_require__(f).catch((err: unknown) => {
            throw new ReflectionException(`Cannot load file ${f}: ${err instanceof Error ? err.message : String(err)}`, err);
          });

          return load.then((module) => {
            const loaded = module as Record<string, unknown> | (Class<unknown> & { name: string });
            // __spinajs_require__ unwraps a default export to the class itself
            const fTypes: Record<string, unknown> = typeof loaded === 'function' ? { [loaded.name]: loaded } : loaded;
            const _k = Object.keys(fTypes);
            if (_k.length === 0) {
              logger.warn({ file: f }, 'File ${file} does not contain any exported type !');
              return [];
            }

            const seen = new Set<unknown>();
            const found: Array<ClassInfo<any>> = [];

            for (const key of _k) {
              const nameToResolve = typeMatcher ? typeMatcher(path.parse(f).name, key) : key;
              const type = fTypes[`${nameToResolve}`] as Class<any>;

              // constants and arrow functions cannot be classes; a class exported under
              // two names, or picked by a typeMatcher for every key, is listed once
              if (typeof type !== 'function' || !type.prototype || seen.has(type)) {
                continue;
              }
              seen.add(type);

              found.push({ file: f, name: nameToResolve, instance: undefined, type });
            }

            return found;
          });
        });

      return resolved((await Promise.all(fPromises)).flat());
    }
  };
}
