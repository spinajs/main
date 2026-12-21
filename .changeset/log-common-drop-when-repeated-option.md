---
"@spinajs/log-common": major
"@spinajs/log": major
---

The deprecated `logger.whenRepeated` option is removed (from `ILogOptions` and the `logger` schema): use `logger.filters: [{ type: "WhenRepeatedFilter", timeout, maxKeys }]` instead.
