---
"@spinajs/http": major
"@spinajs/reflection": major
---

`typescript` of `@spinajs/http` and `glob` of `@spinajs/reflection` are optional peer dependencies: `@spinajs/http` no longer installs `typescript`, `@spinajs/reflection` no longer installs `glob`.

Migration: an app without a manifest (`system.manifest.mode` `off`, the default) installs `typescript` as a dependency, ships a controller cache built ahead of time with `spinajs http:controllers:cache`, or switches to the manifest (`spinajs build`, mode `prefer` or `require`); otherwise the first controller the cache has to parse fails the boot with `NoControllerMetadata` naming the peer. An app that scans directories with `@ResolveFromFiles` / `@ListFromFiles` installs `glob` `^8` (`@spinajs/configuration` still depends on it today); without it the first scan throws `ReflectionException`.
