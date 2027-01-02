---
"@spinajs/authn-keys": major
---

The package no longer installs `@spinajs/log`, and with it `@spinajs/fs`; it uses only `@spinajs/log-common`. An application that got `@spinajs/log` only this way lists it in its own `package.json` (`npm install @spinajs/log`) and imports it once: `import '@spinajs/log';`. Without a log package the keys work and write no log lines, and the `authn:key-*` commands show no output, because they print through the logger.
