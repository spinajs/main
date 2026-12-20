import { isAbsolute, resolve } from 'node:path';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

export interface PackageConfigDir {
  /** npm name of the registering package, e.g. `'@acme/billing'`; used in messages and to match manifest entries */
  readonly package: string;
  /** absolute path of the package's built config dir */
  readonly dir: string;
}

interface PackageConfigDirRegistry {
  entries: PackageConfigDir[];
  /**
   * Set by `FrameworkConfiguration`: `loading` when its first load begins, `loaded` when that load ends, whether it
   * succeeded or not. A dir registered from then on would be read partly or not at all.
   */
  phase: 'open' | 'loading' | 'loaded';
}

export const PACKAGE_CONFIG_DIRS: PackageConfigDirRegistry = { entries: [], phase: 'open' };

/**
 * Adds a package's config dir to the package layer, after the `@spinajs` dirs. Call from a Bootstrapper (or at module
 * import). Idempotent per package: the same package with the same dir is a no-op at any time, another dir throws
 * InvalidOperation. A new registration throws InvalidOperation from the moment the first configuration load begins:
 * while it loads (a config file imports the package, which registers at module import) and after it has loaded.
 * A `dir` that is not absolute throws InvalidArgument.
 */
export function registerPackageConfigDir(entry: PackageConfigDir): void {
  if (!isAbsolute(entry.dir)) {
    throw new InvalidArgument(`Package ${entry.package} registers the config dir ${entry.dir}, which is not an absolute path: compute it from the package's module URL`);
  }
  const known = PACKAGE_CONFIG_DIRS.entries.find((e) => e.package === entry.package);
  if (known) {
    if (resolve(known.dir) === resolve(entry.dir)) return;
    throw new InvalidOperation(`Package ${entry.package} already registered its config dir ${known.dir}, it cannot register ${entry.dir} as well`);
  }
  if (PACKAGE_CONFIG_DIRS.phase === 'loading') {
    throw new InvalidOperation(
      `Package ${entry.package} registers its config dir ${entry.dir} while the configuration loads, because a config file imports the package and the package registers at module import, so its config files would be read partly or not at all: register the dir from a Bootstrapper and import ${entry.package} in the app's entry before the bootstrappers run`,
    );
  }
  if (PACKAGE_CONFIG_DIRS.phase === 'loaded') {
    throw new InvalidOperation(
      `Package ${entry.package} registers its config dir ${entry.dir} after the configuration has loaded, so its config files would not be read: import ${entry.package} in the app's entry before the bootstrappers run`,
    );
  }
  PACKAGE_CONFIG_DIRS.entries.push({ package: entry.package, dir: entry.dir });
}

/** In registration order. */
export function registeredPackageConfigDirs(): readonly PackageConfigDir[] {
  return PACKAGE_CONFIG_DIRS.entries;
}

/** Test seam: forgets every registration and that the configuration has loaded. */
export function resetPackageConfigDirs(): void {
  PACKAGE_CONFIG_DIRS.entries = [];
  PACKAGE_CONFIG_DIRS.phase = 'open';
}
