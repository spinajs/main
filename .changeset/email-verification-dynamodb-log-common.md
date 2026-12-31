---
"@spinajs/email-verification-dynamodb": major
---

The package no longer installs `@spinajs/log`, and with it `@spinajs/fs`; it uses only `@spinajs/log-common`. An application that got one of them only this way lists it in its own `package.json` and imports it once: `import '@spinajs/log';`, in a config module when the `spinajs` commands should log too. Without a log package the store works and writes no log lines.
