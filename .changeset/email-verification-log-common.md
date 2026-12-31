---
"@spinajs/email-verification": major
"@spinajs/email-verification-orm": major
"@spinajs/email-verification-redis": major
---

The packages no longer install `@spinajs/log`, and with it `@spinajs/fs`; they use only `@spinajs/log-common`. An application that got one of them only this way lists it in its own `package.json`:

```sh
npm install @spinajs/log
```

and imports it once, in the application and in a config module when the `spinajs` commands should log too: `import '@spinajs/log';`.

Without a log package the email check works and writes no log lines, so the reason of a refusal is not recorded.

`email-verification:block`, `email-verification:allow` and `email-verification:unlist` print the number of domains to the terminal, as the other commands do, and no longer write it to the `email-verification` logger.
