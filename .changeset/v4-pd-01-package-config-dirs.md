---
"@spinajs/configuration": minor
---

A package outside the `@spinajs` scope can ship its own config files: `registerPackageConfigDir({ package, dir })`, called from a `Bootstrapper` before `DI.resolve(Configuration)`, adds the package's built config dir to the package layer, after the `@spinajs` dirs and in registration order. With a manifest, the package's `configFiles` entry is used when the manifest lists it (only files inside the registered dir are read), otherwise the dir is globbed. Registering a new package from the moment the first configuration load begins throws `InvalidOperation`, naming the package and the fix; a registration made by a config file's import fails the load. A `dir` that is not absolute throws `InvalidArgument`. Without a registration the config dirs are unchanged.
