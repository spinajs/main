import { isAbsolute, resolve } from 'node:path';
import { Configuration } from '@spinajs/configuration-common';
import { DI, token, type IContainer } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

import type { FrameworkConfiguration } from './configuration.js';

export interface PackageConfigDir {
  /** npm name of the registering package, e.g. `'@acme/billing'`; used in messages and to match manifest entries */
  readonly package: string;
  /** absolute path of the package's built config dir */
  readonly dir: string;
}

/** DI values, one per package, as CONFIGURATION_SCHEMA holds schemas. */
export const PACKAGE_CONFIG_DIRS = token<PackageConfigDir>('__package_config_dir__');

const ownDirs = (container: IContainer) => container.Cache.get(PACKAGE_CONFIG_DIRS.key, false) as PackageConfigDir[];

/**
 * Adds a package's built config dir to the package layer, after the `@spinajs` dirs. Call at module import and from a
 * Bootstrapper: a module's top level runs once per process, and `DI.clear()` drops what it registered. Idempotent per
 * package. Throws InvalidArgument for a relative dir, InvalidOperation for another dir of the same package and for a
 * package in the `@spinajs/` scope.
 *
 * Never throws for its timing: a dir registered after a Configuration of `container` or of a container below it loaded
 * is read by the next `load()` of that Configuration, and until then its reads throw InvalidOperation. Import the
 * package in the app's entry: that `load()` is meant for before the app serves, because reads that run beside it see
 * a partial tree.
 */
export function registerPackageConfigDir(entry: PackageConfigDir, container: IContainer = DI.RootContainer): void {
  // The `@spinajs` dirs are found without a registration: the dir would be merged twice.
  if (entry.package.startsWith('@spinajs/')) {
    throw new InvalidOperation(`Package ${entry.package} cannot register the config dir ${entry.dir}: the configuration finds the config dirs of the @spinajs scope itself`);
  }
  if (!isAbsolute(entry.dir)) {
    throw new InvalidArgument(`Package ${entry.package} registers the config dir ${entry.dir}, which is not an absolute path: compute it from the package's module URL`);
  }
  const known = registeredPackageConfigDirs(container).find((e) => e.package === entry.package);
  if (known) {
    if (resolve(known.dir) === resolve(entry.dir)) return;
    throw new InvalidOperation(`Package ${entry.package} already registered its config dir ${known.dir}, it cannot register ${entry.dir} as well`);
  }
  container.register({ package: entry.package, dir: entry.dir }).asValue(PACKAGE_CONFIG_DIRS.key);
}

/** The dirs the Configuration of `container` reads, in registration order: those of its ancestors, then its own. */
export function registeredPackageConfigDirs(container: IContainer = DI.RootContainer): readonly PackageConfigDir[] {
  const inherited = container.Parent ? registeredPackageConfigDirs(container.Parent) : [];
  return [...inherited, ...ownDirs(container).filter((entry) => !inherited.some((known) => known.package === entry.package))];
}

/** How many registrations the lineage of `container` holds. Allocates nothing: every configuration read asks it. */
export function countPackageConfigDirs(container: IContainer): number {
  let count = 0;
  for (let c: IContainer | undefined = container; c; c = c.Parent) count += ownDirs(c).length;
  return count;
}

/** Names of the packages registered since the Configuration of `container` last loaded; empty when it has not loaded. */
export function pendingPackageConfigDirs(container: IContainer = DI.RootContainer): readonly string[] {
  for (let c: IContainer | undefined = container; c; c = c.Parent) {
    // An isolated child caches its instance under the class its ancestor registered, which `get(…, false)` does not follow.
    const type = c.getRegisteredTypes(Configuration, true)?.at(-1);
    // Read by its member, not by instanceof: a second installed copy of this package has a class of its own.
    const loaded = (c.get(Configuration, false) ?? (type && (c.Cache.get(type, false) as unknown[]).at(-1))) as Partial<FrameworkConfiguration> | undefined;
    if (loaded) return loaded.PendingPackageConfigDirs ?? [];
    if (c.Registry.ownsRegistration(Configuration)) return [];
  }
  return [];
}
