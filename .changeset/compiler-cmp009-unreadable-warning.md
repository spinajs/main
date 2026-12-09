---
"@spinajs/compiler": minor
---

`CMP009` is a warning, not an info, when a controller or socket controller extends a class of a dependency whose manifest fragment this compiler cannot read (another manifest version, or a fragment that fails the schema): the routes and handlers of that class are missing from the manifest until the dependency is rebuilt or upgraded. `spinajs build --fail-on-warning` now fails on it. A dependency that ships no fragment is still reported as info.
