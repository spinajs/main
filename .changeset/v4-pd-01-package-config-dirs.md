---
"@spinajs/configuration": minor
---

A package outside the `@spinajs` scope can ship its own config files: `registerPackageConfigDir({ package, dir })`, called at module import and from a `Bootstrapper`, adds the package's built config dir to the package layer, after the `@spinajs` dirs and in registration order. With a manifest, the package's `configFiles` entry is used when the manifest lists it (only files inside the registered dir are read), otherwise the dir is globbed. A dir registered while the configuration loads is part of that load. A dir registered after the load is read by the next `Configuration.load()`; until then reads of the loaded Configuration throw `InvalidOperation`, naming the package and the fix, and `pendingPackageConfigDirs()` lists the packages. `registeredPackageConfigDirs()` lists every registered dir. A `dir` that is not absolute throws `InvalidArgument`. Without a registration the config dirs are unchanged.
