---
"@spinajs/configuration": minor
---

A package outside the `@spinajs` scope can ship its own config files: `registerPackageConfigDir({ package, dir })`, called from a `Bootstrapper` before `DI.resolve(Configuration)`, adds the package's built config dir to the package layer, after the `@spinajs` dirs and in registration order. With a manifest, the package's `configFiles` entry is used when the manifest lists it, otherwise the dir is globbed. Registering a new package after the configuration has loaded throws `InvalidOperation`, naming the package and the fix. Without a registration the config dirs are unchanged.
