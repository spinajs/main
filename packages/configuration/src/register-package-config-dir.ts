import { isAbsolute, resolve } from 'node:path';
import { Configuration } from '@spinajs/configuration-common';
import { DI, type IContainer } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

import { PACKAGE_CONFIG_DIRS, registeredPackageConfigDirs, type PackageConfigDir } from './package-config-dirs.js';
import { resolvedConfigurationOf } from './schemas.js';

/**
 * Adds a package's built config dir to the package layer, after the `@spinajs` dirs. Call at module import and from a
 * Bootstrapper: a module's top level runs once per process, and `DI.clear()` drops what it registered. Idempotent per
 * package. Throws InvalidArgument for a relative dir, InvalidOperation for another dir of the same package and for a
 * package in the `@spinajs/` scope.
 *
 * Never throws for its timing: a dir registered after the Configuration of `container` loaded is read by its next
 * `load()`, and until then every read of that Configuration throws InvalidOperation. An already loaded Configuration
 * of a child container is not told of a registration in its parent; its next `load()` reads the dir too.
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

  // A Configuration further up the lineage does not read the dirs of `container`.
  if (container.Registry.ownsRegistration(Configuration)) {
    resolvedConfigurationOf(container)?.PendingPackageConfigDirs.push(entry.package);
  }
}

/** Names of the packages registered since the Configuration of `container` last loaded; empty when it has not loaded. */
export function pendingPackageConfigDirs(container: IContainer = DI.RootContainer): readonly string[] {
  return resolvedConfigurationOf(container)?.PendingPackageConfigDirs ?? [];
}
