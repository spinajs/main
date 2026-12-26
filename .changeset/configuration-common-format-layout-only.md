---
"@spinajs/configuration-common": patch
"@spinajs/internal-logger": patch
"@spinajs/log-common": patch
---

`format()` expands the placeholders of the layout only. A `${...}` inside a log message, a printf argument, an error message or any other value is printed as it stands; it used to be expanded, so text from outside that contained `${env:NAME}` put the variable into the log. A message that relied on it (`log.info('at ${time:HH:mm}')`) builds the text itself or moves the placeholder to the target's `layout`.
