---
"@spinajs/templates-image": patch
"@spinajs/templates-pdf": patch
"@spinajs/authn-cache": patch
"@spinajs/authz-cache": patch
---

`templates-image` and `templates-pdf` list `@spinajs/cli` and `@spinajs/log-common` in `dependencies`: their commands `render-image` and `render-pdf` import them, and an installation that hides unlisted packages (pnpm, Yarn PnP) could not load the commands. `authn-cache` and `authz-cache` list `@spinajs/util`.
