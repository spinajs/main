---
"@spinajs/compiler": minor
---

`spinajs doctor` reports the `AUTHZ` findings and entry points of the app's own workspace packages when the app's `package.json` lists them in `spinajs.doctor.ownPackages` (package names, `*` for any run of characters other than `/`, such as `"@acme/*"`). Without the list only the app package is reported, as before.
