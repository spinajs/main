import { resolve } from 'node:path';
import { InvalidOperation } from '@spinajs/exceptions';

export interface PackageConfigDir {
  /** npm name of the registering package, e.g. `'@acme/billing'`; used in messages and to match manifest entries */
  readonly package: string;
  /** absolute path of the package's built config dir */
  readonly dir: string;
}

interface PackageConfigDirRegistry {
  entries: PackageConfigDir[];
  /** Set by `FrameworkConfiguration` once it has loaded: a dir registered later would never be read. */
  loaded: boolean;
}

export const PACKAGE_CONFIG_DIRS: PackageConfigDirRegistry = { entries: [], loaded: false };

/**
 * Adds a package's config dir to the package layer, after the `@spinajs` dirs. Call from a Bootstrapper (or at module
 * import). Idempotent per package; a second call with another dir throws InvalidOperation. Throws InvalidOperation
 * after Configuration has loaded.
 */
export function registerPackageConfigDir(entry: PackageConfigDir): void {
  const known = PACKAGE_CONFIG_DIRS.entries.find((e) => e.package === entry.package);
  if (known) {
    if (resolve(known.dir) === resolve(entry.dir)) return;
    throw new InvalidOperation(`Package ${entry.package} already registered its config dir ${known.dir}, it cannot register ${entry.dir} as well`);
  }
  if (PACKAGE_CONFIG_DIRS.loaded) {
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
  PACKAGE_CONFIG_DIRS.loaded = false;
}
