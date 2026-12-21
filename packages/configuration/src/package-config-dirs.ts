import { DI, token, type IContainer } from '@spinajs/di';

export interface PackageConfigDir {
  /** npm name of the registering package, e.g. `'@acme/billing'`; used in messages and to match manifest entries */
  readonly package: string;
  /** absolute path of the package's built config dir */
  readonly dir: string;
}

/** DI values, one per package, as CONFIGURATION_SCHEMA holds schemas. */
export const PACKAGE_CONFIG_DIRS = token<PackageConfigDir>('__package_config_dir__');

/** The dirs the Configuration of `container` reads, in registration order: those of its ancestors, then its own. */
export function registeredPackageConfigDirs(container: IContainer = DI.RootContainer): readonly PackageConfigDir[] {
  const inherited = container.Parent ? registeredPackageConfigDirs(container.Parent) : [];
  const own = (container.Cache.get(PACKAGE_CONFIG_DIRS.key, false) ?? []) as PackageConfigDir[];
  return [...inherited, ...own.filter((entry) => !inherited.some((known) => known.package === entry.package))];
}
