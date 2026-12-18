---
"@spinajs/http": minor
---

From the 3.x merge-up (#953): `@MountWhen(condition)` mounts a controller only when its condition, asked once per boot with the container and the configuration, returns `true`; a controller left unmounted has no routes and is missing from `Controllers.Controllers`.
